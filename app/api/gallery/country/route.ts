import { NextRequest, NextResponse } from "next/server";
import { GetObjectCommand, ListObjectsV2Command, NoSuchKey, S3Client } from "@aws-sdk/client-s3";
import { COUNTRIES, TRAVEL_DATA } from "@/data/locations";
import type { CountryGalleryImage, DestinationData } from "@/types";

export const runtime = "nodejs";

const IMAGE_EXTENSIONS = /\.(avif|gif|jpe?g|png|webp)$/i;
const CAPTIONS_FILE_NAME = "captions.json";
const SERVER_CACHE_TTL_MS = 60_000;

const serverCountryCache = new Map<
  string,
  { images: CountryGalleryImage[]; expires: number }
>();

let cachedS3Client: S3Client | null = null;
let cachedS3Key = "";

type CaptionManifest = Record<string, string>;

type CityRecord = {
  countryId: string;
  countryName: string;
  destination: DestinationData;
  destinationKey: string;
};

function getCountryName(countryId: string) {
  return COUNTRIES.find((country) => country.id === countryId)?.name ?? countryId;
}

function normalizePrefix(prefix: string) {
  return prefix.endsWith("/") ? prefix : `${prefix}/`;
}

function encodeObjectKey(key: string) {
  return key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function buildPublicUrl(baseUrl: string, objectKey: string, version?: string) {
  const normalizedBaseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const url = new URL(encodeObjectKey(objectKey), normalizedBaseUrl);
  if (version) url.searchParams.set("v", version);
  return url.toString();
}

function getObjectName(key: string) {
  return key.split("/").pop() ?? key;
}

function getCityPrefixes(record: CityRecord) {
  return [
    ...new Set(
      [
        record.destination.photoFolder,
        `${record.countryName}/${record.destination.name}`,
        `${record.countryName}/${record.destination.id}`,
        `${record.countryId}/${record.destination.name}`,
        `${record.countryId}/${record.destination.id}`,
      ]
        .filter((value): value is string => Boolean(value))
        .map(normalizePrefix)
    ),
  ];
}

function normalizeCaptionManifest(value: unknown): CaptionManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  return Object.entries(value as Record<string, unknown>).reduce<CaptionManifest>(
    (accumulator, [entryKey, entryValue]) => {
      if (typeof entryValue !== "string") return accumulator;
      const normalizedValue = entryValue.trim();
      if (!normalizedValue) return accumulator;
      accumulator[entryKey] = normalizedValue;
      return accumulator;
    },
    {}
  );
}

async function getCaptionManifest(client: S3Client, bucketName: string, key: string) {
  try {
    const response = await client.send(
      new GetObjectCommand({
        Bucket: bucketName,
        Key: key,
      })
    );
    const body = await response.Body?.transformToString();
    if (!body) return {};
    return normalizeCaptionManifest(JSON.parse(body));
  } catch (error) {
    if (error instanceof NoSuchKey) return {};
    const statusCode =
      typeof error === "object" && error !== null && "$metadata" in error
        ? (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
        : undefined;
    if (statusCode === 404) return {};
    return {};
  }
}

function getS3Client() {
  const endpoint =
    process.env.R2_ENDPOINT ??
    (process.env.R2_ACCOUNT_ID ? `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : null);
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;

  if (!endpoint || !accessKeyId || !secretAccessKey) {
    return null;
  }

  const key = `${endpoint}|${accessKeyId}`;
  if (cachedS3Client && cachedS3Key === key) {
    return cachedS3Client;
  }

  cachedS3Key = key;
  cachedS3Client = new S3Client({
    region: "auto",
    endpoint,
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
  });
  return cachedS3Client;
}

function getMissingConfig() {
  const missing: string[] = [];
  if (!process.env.R2_BUCKET_NAME) missing.push("R2_BUCKET_NAME");
  if (!process.env.R2_PUBLIC_BASE_URL && !process.env.NEXT_PUBLIC_TRIP_PHOTO_BASE_URL) {
    missing.push("R2_PUBLIC_BASE_URL or NEXT_PUBLIC_TRIP_PHOTO_BASE_URL");
  }
  if (!process.env.R2_ENDPOINT && !process.env.R2_ACCOUNT_ID) {
    missing.push("R2_ENDPOINT or R2_ACCOUNT_ID");
  }
  if (!process.env.R2_ACCESS_KEY_ID) missing.push("R2_ACCESS_KEY_ID");
  if (!process.env.R2_SECRET_ACCESS_KEY) missing.push("R2_SECRET_ACCESS_KEY");
  return missing;
}

async function listObjectsUnderPrefix(
  client: S3Client,
  bucketName: string,
  rootPrefix: string
): Promise<{ key: string; version: string }[]> {
  const entries: { key: string; version: string }[] = [];
  const seenTokens = new Set<string>();
  let continuationToken: string | undefined;

  do {
    const response = await client.send(
      new ListObjectsV2Command({
        Bucket: bucketName,
        Prefix: rootPrefix,
        ContinuationToken: continuationToken,
      })
    );

    for (const entry of response.Contents ?? []) {
      const key = entry.Key;
      if (!key || key.endsWith("/")) continue;
      const version =
        entry.ETag?.replace(/^"|"$/g, "") || entry.LastModified?.toISOString() || "";
      entries.push({ key, version });
    }

    if (!response.IsTruncated) break;
    continuationToken = response.NextContinuationToken;
    if (!continuationToken || seenTokens.has(continuationToken)) {
      throw new Error("Object listing returned an invalid continuation token.");
    }
    seenTokens.add(continuationToken);
  } while (continuationToken);

  return entries;
}

export async function GET(request: NextRequest) {
  const countryId = request.nextUrl.searchParams.get("countryId");
  if (!countryId) {
    return NextResponse.json({ error: "countryId is required." }, { status: 400 });
  }

  if (!Object.hasOwn(TRAVEL_DATA, countryId) || !TRAVEL_DATA[countryId]) {
    return NextResponse.json({ error: "Country not found." }, { status: 404 });
  }

  const bucketName = process.env.R2_BUCKET_NAME;
  const publicBaseUrl =
    process.env.R2_PUBLIC_BASE_URL ?? process.env.NEXT_PUBLIC_TRIP_PHOTO_BASE_URL ?? null;
  const client = getS3Client();

  if (!bucketName || !publicBaseUrl || !client) {
    return NextResponse.json(
      {
        images: [],
        configured: false,
        missing: getMissingConfig(),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const cacheKey = `${bucketName}:${countryId}`;
  const cached = serverCountryCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) {
    return NextResponse.json(
      { images: cached.images, configured: true },
      { headers: { "Cache-Control": "public, s-maxage=60, must-revalidate" } }
    );
  }

  const countryName = getCountryName(countryId);
  const visitedCities: CityRecord[] = Object.values(TRAVEL_DATA[countryId].destinations)
    .filter((destination) => destination.visited)
    .sort((left, right) =>
      left.name.localeCompare(right.name, "en", { sensitivity: "base", numeric: true })
    )
    .map((destination) => ({
      countryId,
      countryName,
      destination,
      destinationKey: `${countryId}:${destination.id}`,
    }));

  const prefixToCity = new Map<string, CityRecord>();
  const rootPrefixes = new Set<string>([
    normalizePrefix(countryName),
    normalizePrefix(countryId),
  ]);

  for (const city of visitedCities) {
    for (const prefix of getCityPrefixes(city)) {
      prefixToCity.set(prefix.toLowerCase(), city);
      const topSegment = prefix.split("/")[0];
      if (topSegment) {
        rootPrefixes.add(normalizePrefix(topSegment));
      }
    }
  }

  try {
    // List all candidate root prefixes in parallel instead of sequentially
    const prefixResults = await Promise.all(
      [...rootPrefixes].map((rootPrefix) =>
        listObjectsUnderPrefix(client, bucketName, rootPrefix)
      )
    );

    const cityImageKeys = new Map<string, Map<string, string>>();
    const captionObjectKeys = new Map<string, string>();

    for (const entries of prefixResults) {
      for (const { key, version } of entries) {
        const lastSlash = key.lastIndexOf("/");
        if (lastSlash <= 0) continue;

        const folderPrefix = key.slice(0, lastSlash + 1);
        const fileName = key.slice(lastSlash + 1);
        const city = prefixToCity.get(folderPrefix.toLowerCase());
        if (!city) continue;

        if (fileName.toLowerCase() === CAPTIONS_FILE_NAME) {
          captionObjectKeys.set(city.destinationKey, key);
          continue;
        }

        if (!IMAGE_EXTENSIONS.test(fileName)) continue;

        let files = cityImageKeys.get(city.destinationKey);
        if (!files) {
          files = new Map<string, string>();
          cityImageKeys.set(city.destinationKey, files);
        }
        files.set(key, version);
      }
    }

    const captionEntries = [...captionObjectKeys.entries()];
    const captionResults = await Promise.all(
      captionEntries.map(async ([destKey, objectKey]) => {
        const manifest = await getCaptionManifest(client, bucketName, objectKey);
        return [destKey, manifest] as const;
      })
    );
    const captionsByCity = new Map<string, CaptionManifest>(captionResults);

    const images: CountryGalleryImage[] = [];
    for (const city of visitedCities) {
      const files = cityImageKeys.get(city.destinationKey);
      if (!files || files.size === 0) continue;

      const manifest = captionsByCity.get(city.destinationKey) ?? {};
      const sortedKeys = [...files.keys()].sort((left, right) =>
        left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" })
      );

      sortedKeys.forEach((key, index) => {
        const version = files.get(key) || undefined;
        images.push({
          id: key,
          url: buildPublicUrl(publicBaseUrl, key, version),
          caption:
            manifest[key] ?? manifest[getObjectName(key)] ?? `${city.destination.name} - ${index + 1}`,
          destinationKey: city.destinationKey,
          destinationId: city.destination.id,
          destinationName: city.destination.name,
        });
      });
    }

    serverCountryCache.set(cacheKey, {
      images,
      expires: Date.now() + SERVER_CACHE_TTL_MS,
    });

    return NextResponse.json(
      {
        images,
        configured: true,
      },
      {
        headers: {
          "Cache-Control": "public, s-maxage=60, must-revalidate",
        },
      }
    );
  } catch (error) {
    console.error("Failed to load country gallery:", countryId, error);
    return NextResponse.json(
      {
        images: [],
        configured: true,
      },
      {
        status: 500,
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  }
}
