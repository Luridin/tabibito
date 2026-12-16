"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Image, { getImageProps } from "next/image";
import AnimatedCount from "@/components/AnimatedCount";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ImageOff,
  Maximize2,
  RefreshCw,
  X,
} from "lucide-react";
import { APP_BASE_PATH } from "@/lib/constants";
import { resolveJournalSelection } from "@/lib/selection";
import { computeWorldLayout, getFolderStandPoint, type WorldPoint } from "@/lib/world-layout";
import type {
  Country,
  CountryGalleryImage,
  CountryGalleryResponse,
  JournalPageData,
  JournalSelection,
} from "@/types";

const CACHE_DURATION_MS = 60_000;
const countryCache = new Map<string, { content: CountryGalleryResponse; expires: number }>();
const inFlightCountryRequests = new Map<string, Promise<CountryGalleryResponse | null>>();
const preloadedImageUrls = new Set<string>();

const STACK_IMAGE_SIZES = "(max-width: 700px) 90vw, 620px";
const LIGHTBOX_IMAGE_SIZES = "94vw";
const MAX_VISIBLE_STACK = 8;
const SCROLL_STEP_PX = 220;

const COUNTRY_ARTWORK: Record<string, string> = {
  IN: "/pixel-journal/countries/india.webp",
  TH: "/pixel-journal/countries/thailand.webp",
  AE: "/pixel-journal/countries/uae.webp",
};

type GridPoint = WorldPoint;

interface DustPuff {
  id: number;
  x: number;
  y: number;
}

type CountryContentResult =
  | { content: CountryGalleryResponse; error?: never }
  | { content?: never; error: string };

function isLowBandwidthConnection(): boolean {
  if (typeof navigator === "undefined") return false;
  const connection = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }
  ).connection;
  return Boolean(connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType ?? ""));
}

function preloadGalleryPhotos(images: CountryGalleryImage[], startIndex: number, count: number) {
  if (typeof window === "undefined" || !images.length || isLowBandwidthConnection()) return;
  const end = Math.min(images.length, startIndex + count);
  for (let i = Math.max(0, startIndex); i < end; i++) {
    const target = images[i];
    if (!target || preloadedImageUrls.has(target.url)) continue;
    preloadedImageUrls.add(target.url);
    const { props } = getImageProps({
      src: target.url,
      alt: target.caption,
      fill: true,
      sizes: STACK_IMAGE_SIZES,
    });
    const img = new window.Image();
    img.decoding = "async";
    if (props.sizes) img.sizes = props.sizes;
    if (props.srcSet) img.srcset = props.srcSet;
    img.src = props.src;
  }
}

function getCachedCountryContent(countryId: string): CountryContentResult | null {
  const cached = countryCache.get(countryId);
  return cached && cached.expires > Date.now() ? { content: cached.content } : null;
}

function fetchCountryGalleryData(countryId: string): Promise<CountryGalleryResponse | null> {
  const cached = getCachedCountryContent(countryId);
  if (cached?.content) {
    return Promise.resolve(cached.content);
  }

  const existing = inFlightCountryRequests.get(countryId);
  if (existing) return existing;

  const params = new URLSearchParams({ countryId });
  const request = fetch(`${APP_BASE_PATH}/api/gallery/country?${params}`, {
    cache: "no-store",
  })
    .then(async (response) => {
      if (!response.ok) return null;
      const content = (await response.json()) as CountryGalleryResponse;
      if (content.configured) {
        countryCache.set(countryId, { content, expires: Date.now() + CACHE_DURATION_MS });
      }
      return content;
    })
    .catch(() => null)
    .finally(() => {
      inFlightCountryRequests.delete(countryId);
    });

  inFlightCountryRequests.set(countryId, request);
  return request;
}

function prefetchCountryGallery(countryId: string, preloadImagesCount = 0) {
  void fetchCountryGalleryData(countryId).then((content) => {
    if (content?.images.length && preloadImagesCount > 0) {
      preloadGalleryPhotos(content.images, 0, preloadImagesCount);
    }
  });
}

function useCountryGallery(countryId: string) {
  const [result, setResult] = useState<CountryContentResult | null>(() =>
    getCachedCountryContent(countryId)
  );
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (getCachedCountryContent(countryId)) return;

    let active = true;
    void fetchCountryGalleryData(countryId).then((content) => {
      if (!active) return;
      if (content) {
        setResult({ content });
      } else {
        setResult({ error: "The journal couldn’t be loaded. Please try again." });
      }
    });

    return () => {
      active = false;
    };
  }, [countryId, attempt]);

  const retry = () => {
    countryCache.delete(countryId);
    inFlightCountryRequests.delete(countryId);
    setResult(null);
    setAttempt((previous) => previous + 1);
  };

  return { result, retry };
}

const PhotoFrame = memo(function PhotoFrame({
  image,
  priority,
  sizes = STACK_IMAGE_SIZES,
  className = "deck-photo",
}: {
  image: CountryGalleryImage;
  priority: boolean;
  sizes?: string;
  className?: string;
}) {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const [loadedSource, setLoadedSource] = useState<string | null>(null);

  if (failedSource === image.url) {
    return (
      <div className="photo-unavailable">
        <ImageOff size={28} strokeWidth={1.2} />
        <p>This photo is unavailable.</p>
      </div>
    );
  }

  return (
    <>
      {loadedSource !== image.url && (
        <div className="photo-loading" role="status">
          <span className="sr-only">Loading photo</span>
        </div>
      )}
      <Image
        src={image.url}
        alt={image.caption}
        fill
        sizes={sizes}
        loading={priority ? "eager" : "lazy"}
        decoding="async"
        fetchPriority={priority ? "high" : "auto"}
        className={className}
        draggable={false}
        onLoad={() => setLoadedSource(image.url)}
        onError={() => setFailedSource(image.url)}
      />
    </>
  );
});

function FullscreenPhotoModal({
  images,
  index,
  countryName,
  onClose,
  onMove,
}: {
  images: CountryGalleryImage[];
  index: number;
  countryName: string;
  onClose: () => void;
  onMove: (step: number) => void;
}) {
  const reducedMotion = useReducedMotion();
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const image = images[index];
  const canNavigate = images.length > 1;

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else if (event.key === "ArrowLeft" && canNavigate) {
        event.preventDefault();
        onMove(-1);
      } else if (event.key === "ArrowRight" && canNavigate) {
        event.preventDefault();
        onMove(1);
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [canNavigate, onClose, onMove]);

  return (
    <motion.div
      className="lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${image.destinationName} fullscreen photo ${index + 1} of ${images.length}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reducedMotion ? 0 : 0.2 }}
      onClick={onClose}
    >
      <motion.div
        className="lightbox-shell"
        initial={reducedMotion ? false : { scale: 0.95, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={reducedMotion ? { opacity: 0 } : { scale: 0.96, opacity: 0 }}
        transition={{ duration: reducedMotion ? 0 : 0.24, ease: [0.22, 1, 0.36, 1] }}
        onClick={(event) => event.stopPropagation()}
        onTouchStart={(event) => {
          if (event.touches.length !== 1) return;
          touchStart.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
        }}
        onTouchEnd={(event) => {
          if (!touchStart.current || !event.changedTouches.length) return;
          const dx = event.changedTouches[0].clientX - touchStart.current.x;
          const dy = event.changedTouches[0].clientY - touchStart.current.y;
          if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) onMove(dx < 0 ? 1 : -1);
          touchStart.current = null;
        }}
      >
        <div className="lightbox-topbar">
          <div className="lightbox-meta">
            <span className="lightbox-place">{image.destinationName}</span>
            <span className="lightbox-sep" aria-hidden="true">
              ·
            </span>
            <span className="lightbox-country">{countryName}</span>
            <span className="lightbox-index">
              {String(index + 1).padStart(2, "0")} / {String(images.length).padStart(2, "0")}
            </span>
          </div>
          <button
            type="button"
            className="lightbox-close"
            onClick={onClose}
            aria-label="Close fullscreen photo"
          >
            <X size={18} />
          </button>
        </div>

        <div className="lightbox-stage">
          {canNavigate && (
            <button
              type="button"
              className="lightbox-arrow lightbox-prev"
              onClick={() => onMove(-1)}
              aria-label="Previous photo"
            >
              <ArrowLeft size={20} />
            </button>
          )}
          <div className="lightbox-image-frame">
            <PhotoFrame
              key={image.id}
              image={image}
              priority
              sizes={LIGHTBOX_IMAGE_SIZES}
              className="lightbox-photo"
            />
          </div>
          {canNavigate && (
            <button
              type="button"
              className="lightbox-arrow lightbox-next"
              onClick={() => onMove(1)}
              aria-label="Next photo"
            >
              <ArrowRight size={20} />
            </button>
          )}
        </div>

        <div className="lightbox-footer">
          <p className="lightbox-caption">{image.caption}</p>
        </div>
      </motion.div>
    </motion.div>
  );
}

function CountryScrollDeck({
  country,
  allCountryCities,
  initialDestinationKey,
  onBack,
  onActiveCityChange,
}: {
  country: Country;
  allCountryCities: { key: string; id: string; name: string }[];
  initialDestinationKey: string;
  onBack: () => void;
  onActiveCityChange: (destinationKey: string, destinationId: string, destinationName: string) => void;
}) {
  const { result, retry } = useCountryGallery(country.id);
  // Only integer card boundaries trigger React re-renders; fractional 60/120fps motion writes directly to DOM refs!
  const [baseIndex, setBaseIndex] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const reducedMotion = useReducedMotion();
  const initialJumpDoneRef = useRef(false);
  const snapTimerRef = useRef<number | null>(null);
  const lastReportedCityRef = useRef<string>("");
  const targetPosRef = useRef(0);
  const smoothPosRef = useRef(0);
  const baseIndexRef = useRef(0);
  const activeIndexRef = useRef(0);
  const cardRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const shadeRefs = useRef<Map<number, HTMLSpanElement>>(new Map());

  const content = result?.content;
  const loading = result === null;
  const unavailable = content?.configured === false;
  const images = useMemo(() => content?.images ?? [], [content?.images]);

  const citiesWithPhotos = useMemo(() => {
    const seen = new Map<string, { key: string; id: string; name: string; firstIndex: number }>();
    images.forEach((img, idx) => {
      if (!seen.has(img.destinationKey)) {
        seen.set(img.destinationKey, {
          key: img.destinationKey,
          id: img.destinationId,
          name: img.destinationName,
          firstIndex: idx,
        });
      }
    });
    return [...seen.values()];
  }, [images]);

  const maxIndex = Math.max(0, images.length - 1);
  const safeBaseIndex = Math.max(0, Math.min(maxIndex, baseIndex));
  const safeActiveIndex = Math.max(0, Math.min(maxIndex, activeIndex));
  const activeImage = images[safeActiveIndex];

  // Pure GPU-composited transform + opacity updater (zero React re-render per frame!)
  const applyCardTransforms = useCallback(
    (pos: number) => {
      const clamped = Math.max(0, Math.min(maxIndex, pos));
      const base = Math.floor(clamped);
      const frac = clamped - base;
      const count = Math.min(MAX_VISIBLE_STACK + 1, images.length - base);

      for (let depth = 0; depth < count; depth++) {
        const itemIdx = base + depth;
        const cardEl = cardRefs.current.get(itemIdx);
        if (!cardEl) continue;

        const effectiveDepth = depth - frac;
        let translateY = -effectiveDepth * 22;
        let scale = 1 - effectiveDepth * 0.05;
        let opacity = 1;
        let shadeOpacity = Math.min(0.42, Math.max(0, effectiveDepth) * 0.055);

        if (depth === 0 && frac > 0) {
          const exitEase = 1 - (1 - frac) ** 2.2;
          translateY = exitEase * 140;
          scale = 1 + exitEase * 0.03;
          opacity = Math.max(0, 1 - frac * 1.25);
          shadeOpacity = 0;
        } else if (effectiveDepth > MAX_VISIBLE_STACK - 1) {
          opacity = Math.max(0, MAX_VISIBLE_STACK - effectiveDepth);
        }

        cardEl.style.transform = `translate3d(0, ${translateY}px, 0) scale(${scale})`;
        cardEl.style.opacity = String(opacity);
        cardEl.style.pointerEvents = depth === 0 && frac > 0.45 ? "none" : "auto";

        const shadeEl = shadeRefs.current.get(itemIdx);
        if (shadeEl) {
          shadeEl.style.opacity = String(shadeOpacity);
        }
      }
    },
    [images.length, maxIndex]
  );

  const scrollToIndex = useCallback(
    (targetIdx: number, instant = false) => {
      const clamped = Math.max(0, Math.min(maxIndex, targetIdx));
      if (snapTimerRef.current !== null) {
        window.clearTimeout(snapTimerRef.current);
        snapTimerRef.current = null;
      }
      window.scrollTo({
        top: clamped * SCROLL_STEP_PX,
        behavior: instant || reducedMotion ? "auto" : "smooth",
      });
    },
    [maxIndex, reducedMotion]
  );

  // Sync DOM card positions before paint whenever the visible slice shifts
  useLayoutEffect(() => {
    if (!images.length) return;
    applyCardTransforms(smoothPosRef.current);
  }, [safeBaseIndex, images.length, applyCardTransforms]);

  // If opened from a shared URL with a specific city, jump straight to that city's first photo once loaded
  useEffect(() => {
    if (initialJumpDoneRef.current || !images.length) return;
    initialJumpDoneRef.current = true;
    const match = citiesWithPhotos.find((c) => c.key === initialDestinationKey);
    const startIdx = match ? match.firstIndex : 0;
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: startIdx * SCROLL_STEP_PX, behavior: "auto" });
      targetPosRef.current = startIdx;
      smoothPosRef.current = startIdx;
      baseIndexRef.current = startIdx;
      activeIndexRef.current = startIdx;
      setBaseIndex(startIdx);
      setActiveIndex(startIdx);
      applyCardTransforms(startIdx);
    });
    return () => cancelAnimationFrame(frame);
  }, [applyCardTransforms, citiesWithPhotos, images.length, initialDestinationKey]);

  // Smooth frame-rate-independent damped scroll loop (mutates DOM directly, React updates only on card change)
  useEffect(() => {
    if (!images.length) return;
    let rafId = 0;
    let lastTime = 0;

    const commitPosition = (nextPos: number) => {
      smoothPosRef.current = nextPos;
      const nextBase = Math.max(0, Math.min(maxIndex, Math.floor(nextPos)));
      const nextActive = Math.max(0, Math.min(maxIndex, Math.round(nextPos)));

      if (nextBase !== baseIndexRef.current) {
        baseIndexRef.current = nextBase;
        setBaseIndex(nextBase);
      }
      if (nextActive !== activeIndexRef.current) {
        activeIndexRef.current = nextActive;
        setActiveIndex(nextActive);
      }
      applyCardTransforms(nextPos);
    };

    const tick = (now: number) => {
      const dt = lastTime ? Math.min(0.05, (now - lastTime) / 1000) : 0.016;
      lastTime = now;

      const target = targetPosRef.current;
      const current = smoothPosRef.current;
      const diff = target - current;

      if (reducedMotion || Math.abs(diff) < 0.0008) {
        commitPosition(target);
        rafId = 0;
        lastTime = 0;
        return;
      }

      const alpha = 1 - Math.exp(-dt * 11);
      commitPosition(current + diff * alpha);
      rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (!rafId) {
        lastTime = 0;
        rafId = requestAnimationFrame(tick);
      }
    };

    const onScroll = () => {
      targetPosRef.current = Math.max(0, Math.min(maxIndex, window.scrollY / SCROLL_STEP_PX));
      startLoop();

      if (snapTimerRef.current !== null) {
        window.clearTimeout(snapTimerRef.current);
      }
      snapTimerRef.current = window.setTimeout(() => {
        const current = Math.max(0, Math.min(maxIndex, window.scrollY / SCROLL_STEP_PX));
        const nearest = Math.round(current);
        if (Math.abs(current - nearest) > 0.035) {
          window.scrollTo({
            top: nearest * SCROLL_STEP_PX,
            behavior: reducedMotion ? "auto" : "smooth",
          });
        }
      }, 240);
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (rafId) cancelAnimationFrame(rafId);
      if (snapTimerRef.current !== null) window.clearTimeout(snapTimerRef.current);
    };
  }, [applyCardTransforms, images.length, maxIndex, reducedMotion]);

  // Keyboard arrow stepping when lightbox is closed
  useEffect(() => {
    if (!images.length || lightboxOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement)?.tagName === "SELECT") return;
      if (event.key === "ArrowDown" || event.key === "ArrowRight") {
        event.preventDefault();
        scrollToIndex(activeIndexRef.current + 1);
      } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
        event.preventDefault();
        scrollToIndex(activeIndexRef.current - 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [images.length, lightboxOpen, scrollToIndex]);

  // Sync active city back to HUD & URL as the user scrolls across cities
  useEffect(() => {
    if (!activeImage) return;
    if (lastReportedCityRef.current === activeImage.destinationKey) return;
    lastReportedCityRef.current = activeImage.destinationKey;
    onActiveCityChange(
      activeImage.destinationKey,
      activeImage.destinationId,
      activeImage.destinationName
    );
  }, [activeImage, onActiveCityChange]);

  // Preload upcoming stacked photos ahead of the active index
  useEffect(() => {
    preloadGalleryPhotos(images, safeActiveIndex + 1, 5);
  }, [images, safeActiveIndex]);

  const visibleSlice = useMemo(() => {
    if (!images.length) return [];
    const list: { image: CountryGalleryImage; itemIdx: number; depth: number }[] = [];
    const count = Math.min(MAX_VISIBLE_STACK + 1, images.length - safeBaseIndex);
    for (let depth = 0; depth < count; depth++) {
      const itemIdx = safeBaseIndex + depth;
      list.push({ image: images[itemIdx], itemIdx, depth });
    }
    return list;
  }, [safeBaseIndex, images]);

  const dotIndices = useMemo(() => {
    const maxDots = 9;
    if (images.length <= maxDots) {
      return images.map((_, i) => i);
    }
    const half = Math.floor(maxDots / 2);
    let start = safeActiveIndex - half;
    if (start < 0) start = 0;
    if (start + maxDots > images.length) start = images.length - maxDots;
    return Array.from({ length: maxDots }, (_, k) => start + k);
  }, [images, safeActiveIndex]);

  const moveFromLightbox = useCallback(
    (step: number) => {
      if (!images.length) return;
      const next = (activeIndexRef.current + step + images.length) % images.length;
      targetPosRef.current = next;
      smoothPosRef.current = next;
      baseIndexRef.current = next;
      activeIndexRef.current = next;
      scrollToIndex(next, true);
      setBaseIndex(next);
      setActiveIndex(next);
      applyCardTransforms(next);
    },
    [applyCardTransforms, images.length, scrollToIndex]
  );

  const trackHeightStyle =
    images.length > 1
      ? { height: `calc(100svh + ${(images.length - 1) * SCROLL_STEP_PX}px)` }
      : undefined;

  const stackTopPad = Math.min(MAX_VISIBLE_STACK - 1, Math.max(0, images.length - 1)) * 22;

  return (
    <>
      <div className="country-scroll-track" style={trackHeightStyle}>
        <div className="country-sticky-viewport">
          <motion.section
            className="split-stage"
            aria-label={`${country.name} photo carousel`}
            initial={reducedMotion ? false : { opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 10 }}
            transition={{ duration: reducedMotion ? 0 : 0.28, ease: [0.22, 1, 0.36, 1] }}
          >
            {/* LEFT COLUMN: 100% Transparent — Navigate button, Active City Name, Alphabetical Dropdown, Image Description */}
            <div className="split-left">
              <div className="split-top-actions">
                <button
                  type="button"
                  className="navigate-pill-btn"
                  onClick={() => {
                    window.scrollTo({ top: 0, behavior: "auto" });
                    onBack();
                  }}
                >
                  <ArrowLeft size={15} />
                  <span>navigate</span>
                </button>
              </div>

              <h1 className="split-live-city" aria-live="polite">
                {activeImage ? activeImage.destinationName : country.name}
              </h1>

              {(citiesWithPhotos.length > 0 || allCountryCities.length > 0) && (
                <div className="city-select-wrap">
                  <select
                    aria-label="Jump to a city"
                    value={
                      activeImage?.destinationKey ??
                      citiesWithPhotos[0]?.key ??
                      allCountryCities[0]?.key ??
                      ""
                    }
                    disabled={citiesWithPhotos.length === 0}
                    onChange={(event) => {
                      const picked = citiesWithPhotos.find((c) => c.key === event.target.value);
                      if (picked) {
                        scrollToIndex(picked.firstIndex);
                      }
                    }}
                  >
                    {(citiesWithPhotos.length > 0 ? citiesWithPhotos : allCountryCities).map(
                      (city) => (
                        <option key={city.key} value={city.key}>
                          {city.name}
                        </option>
                      )
                    )}
                  </select>
                  <ChevronDown size={15} aria-hidden="true" />
                </div>
              )}

              {activeImage && (
                <div className="split-image-description" aria-live="polite" aria-atomic="true">
                  <p className="split-image-caption">{activeImage.caption}</p>
                </div>
              )}
            </div>

            {/* RIGHT COLUMN: GPU-Accelerated Scroll-Driven 8-Card Stacked Rolodex Deck */}
            <div className="split-right">
              {loading ? (
                <div className="gallery-loading" role="status">
                  <div className="skeleton-card" />
                  <p>Finding the moments…</p>
                </div>
              ) : result.error || unavailable ? (
                <div className="gallery-empty" role="status">
                  <ImageOff size={30} strokeWidth={1.2} aria-hidden="true" />
                  <h3>{unavailable ? "Photos are temporarily unavailable" : "A little detour"}</h3>
                  <p>
                    {result.error ??
                      "Photos and stories are temporarily unavailable. Please check back soon."}
                  </p>
                  <button type="button" className="retry-button" onClick={retry}>
                    <RefreshCw size={14} />
                    Try again
                  </button>
                </div>
              ) : images.length ? (
                <div
                  className="rolodex-wrap"
                  role="region"
                  aria-roledescription="carousel"
                  aria-label={`${country.name} all-city photo stack`}
                >
                  <div className="rolodex-layout">
                    <div
                      className="rolodex-stage"
                      style={{ paddingTop: `${stackTopPad}px` }}
                    >
                      {visibleSlice.map(({ image, itemIdx, depth }) => {
                        const isFront = itemIdx === safeActiveIndex;
                        const zIndex = 40 - depth;

                        return (
                          <button
                            key={image.id}
                            ref={(el) => {
                              if (el) cardRefs.current.set(itemIdx, el);
                              else cardRefs.current.delete(itemIdx);
                            }}
                            type="button"
                            className={`rolodex-card${isFront ? " is-front" : ""}`}
                            style={{ zIndex }}
                            onClick={() => {
                              if (isFront) {
                                setLightboxOpen(true);
                              } else {
                                scrollToIndex(itemIdx);
                              }
                            }}
                            aria-label={
                              isFront
                                ? `Open ${image.destinationName} photo fullscreen: ${image.caption}`
                                : `Scroll to ${image.destinationName} photo ${itemIdx + 1}`
                            }
                          >
                            <div className="rolodex-viewport">
                              <PhotoFrame image={image} priority={depth <= 2} />
                              <span
                                ref={(el) => {
                                  if (el) shadeRefs.current.set(itemIdx, el);
                                  else shadeRefs.current.delete(itemIdx);
                                }}
                                className="rolodex-depth-shade"
                                aria-hidden="true"
                              />
                              {isFront && (
                                <span className="rolodex-zoom-badge" aria-hidden="true">
                                  <Maximize2 size={13} />
                                  <span>FULLSCREEN</span>
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {images.length > 1 && (
                      <div className="rolodex-rail" aria-label="Scroll progress">
                        <span className="rail-scroll-label" aria-hidden="true">
                          ← SCROLL →
                        </span>
                        <div className="rail-dots" role="tablist">
                          {dotIndices.map((dotIdx) => {
                            const isActive = dotIdx === safeActiveIndex;
                            return (
                              <button
                                key={dotIdx}
                                type="button"
                                role="tab"
                                aria-selected={isActive}
                                className={`rail-dot${isActive ? " is-active" : ""}`}
                                onClick={() => scrollToIndex(dotIdx)}
                                aria-label={`Jump to photo ${dotIdx + 1} (${images[dotIdx]?.destinationName})`}
                              />
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="gallery-empty">
                  <ImageOff size={30} strokeWidth={1.2} aria-hidden="true" />
                  <h3>Memories still to be framed</h3>
                  <p>Photos from {country.name} will find their way here soon.</p>
                </div>
              )}
            </div>
          </motion.section>
        </div>
      </div>

      <AnimatePresence>
        {lightboxOpen && activeImage && (
          <FullscreenPhotoModal
            images={images}
            index={safeActiveIndex}
            countryName={country.name}
            onClose={() => setLightboxOpen(false)}
            onMove={moveFromLightbox}
          />
        )}
      </AnimatePresence>
    </>
  );
}

export default function TabibitoApp({
  journalData,
  initialSelection,
}: {
  journalData: JournalPageData;
  initialSelection: JournalSelection;
}) {
  const { countries, destinationsByCountry, totalCountries, totalDestinations } = journalData;
  const worldLayout = useMemo(() => computeWorldLayout(countries), [countries]);
  const { worldWidthVw, isScrollable, startPoint, folderPositions } = worldLayout;
  const reducedMotion = useReducedMotion();

  const [selection, setSelection] = useState(initialSelection);
  const [viewMode, setViewMode] = useState<"map" | "country">("map");

  // Backpacker Rover state (continuous x/y & camera pan driven directly on DOM via GPU translate3d!)
  const [facing, setFacing] = useState<"right" | "left">("right");
  const [isWalking, setIsWalking] = useState(false);
  const [walkingToCountryId, setWalkingToCountryId] = useState<string | null>(null);
  const [arrivedCountryId, setArrivedCountryId] = useState<string | null>(null);
  const [routePath, setRoutePath] = useState<GridPoint[] | null>(null);
  const [dustPuffs, setDustPuffs] = useState<DustPuff[]>([]);
  const [clickPing, setClickPing] = useState<{ id: number; x: number; y: number } | null>(null);
  const [canPanLeft, setCanPanLeft] = useState(false);
  const [canPanRight, setCanPanRight] = useState(isScrollable);

  const walkerPosRef = useRef<GridPoint>(startPoint);
  const walkerElRef = useRef<HTMLDivElement>(null);
  const spriteWrapRef = useRef<HTMLDivElement>(null);
  const facingRef = useRef<"right" | "left">("right");
  const walkAnimRef = useRef<number | null>(null);
  const openTimeoutRef = useRef<number | null>(null);
  const dustCounterRef = useRef(0);

  // Camera & parallax refs for auto-expanding horizontal trail (5+ countries)
  const gridRef = useRef<HTMLDivElement>(null);
  const cameraTrackRef = useRef<HTMLDivElement>(null);
  const sceneryBgRef = useRef<HTMLDivElement>(null);
  const minimapViewportRef = useRef<HTMLSpanElement>(null);
  const minimapWalkerRef = useRef<HTMLSpanElement>(null);
  const cameraXRef = useRef(0);
  const targetCameraXRef = useRef(0);
  const cameraRafRef = useRef<number | null>(null);
  const panEdgesRef = useRef({ left: false, right: isScrollable });
  const dragStateRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startCamX: number;
    dragged: boolean;
  } | null>(null);
  const suppressNextClickRef = useRef(false);

  const { countryId, destinationKey } = selection;

  const getCameraBounds = useCallback(() => {
    const viewportW = gridRef.current?.clientWidth ?? (typeof window !== "undefined" ? window.innerWidth : 1200);
    const trackW = cameraTrackRef.current?.clientWidth ?? viewportW * (worldWidthVw / 100);
    const maxCam = Math.max(0, trackW - viewportW);
    return { viewportW, trackW, maxCam };
  }, [worldWidthVw]);

  // Apply GPU camera transform, subtle scenery parallax, and minimap viewport indicator
  const applyCameraTransform = useCallback(
    (camX: number) => {
      const { viewportW, trackW, maxCam } = getCameraBounds();
      const clamped = Math.max(0, Math.min(maxCam, camX));
      cameraXRef.current = clamped;

      if (cameraTrackRef.current) {
        cameraTrackRef.current.style.transform = `translate3d(${-clamped}px, 0, 0)`;
      }

      if (sceneryBgRef.current) {
        if (isScrollable && maxCam > 0) {
          const progress = clamped / maxCam;
          const parallaxShift = progress * viewportW * 0.16;
          sceneryBgRef.current.style.transform = `translate3d(${-parallaxShift}px, 0, 0)`;
        } else {
          sceneryBgRef.current.style.transform = "translate3d(0, 0, 0)";
        }
      }

      if (minimapViewportRef.current && trackW > 0) {
        const leftPct = (clamped / trackW) * 100;
        const widthPct = Math.min(100, (viewportW / trackW) * 100);
        minimapViewportRef.current.style.left = `${leftPct}%`;
        minimapViewportRef.current.style.width = `${widthPct}%`;
      }

      const nextLeft = clamped > 6;
      const nextRight = clamped < maxCam - 6;
      if (panEdgesRef.current.left !== nextLeft) {
        panEdgesRef.current.left = nextLeft;
        setCanPanLeft(nextLeft);
      }
      if (panEdgesRef.current.right !== nextRight) {
        panEdgesRef.current.right = nextRight;
        setCanPanRight(nextRight);
      }
    },
    [getCameraBounds, isScrollable]
  );

  // Smooth exponential camera damping loop (zero React re-renders during panning)
  const startCameraLoop = useCallback(() => {
    if (cameraRafRef.current !== null) return;
    let lastTime = 0;

    const tick = (now: number) => {
      const dt = lastTime ? Math.min(0.05, (now - lastTime) / 1000) : 0.016;
      lastTime = now;

      const { maxCam } = getCameraBounds();
      const target = Math.max(0, Math.min(maxCam, targetCameraXRef.current));
      targetCameraXRef.current = target;
      const current = cameraXRef.current;
      const diff = target - current;

      if (reducedMotion || Math.abs(diff) < 0.4) {
        applyCameraTransform(target);
        cameraRafRef.current = null;
        return;
      }

      const alpha = 1 - Math.exp(-dt * 10);
      applyCameraTransform(current + diff * alpha);
      cameraRafRef.current = requestAnimationFrame(tick);
    };

    cameraRafRef.current = requestAnimationFrame(tick);
  }, [applyCameraTransform, getCameraBounds, reducedMotion]);

  const panCameraTo = useCallback(
    (nextCamX: number, instant = false) => {
      const { maxCam } = getCameraBounds();
      const clamped = Math.max(0, Math.min(maxCam, nextCamX));
      targetCameraXRef.current = clamped;
      if (instant || reducedMotion) {
        if (cameraRafRef.current !== null) {
          cancelAnimationFrame(cameraRafRef.current);
          cameraRafRef.current = null;
        }
        applyCameraTransform(clamped);
      } else {
        startCameraLoop();
      }
    },
    [applyCameraTransform, getCameraBounds, reducedMotion, startCameraLoop]
  );

  const centerCameraOnPoint = useCallback(
    (pt: GridPoint, instant = false) => {
      if (!isScrollable) return;
      const { viewportW, trackW } = getCameraBounds();
      const walkerPxX = (pt.x / 100) * trackW;
      panCameraTo(walkerPxX - viewportW * 0.5, instant);
    },
    [getCameraBounds, isScrollable, panCameraTo]
  );

  // Apply walker's GPU translate3d position directly inside the world track
  const applyWalkerTransform = useCallback((pt: GridPoint) => {
    const walkerEl = walkerElRef.current;
    const trackEl = cameraTrackRef.current;
    if (!walkerEl || !trackEl) return;
    const pxX = (pt.x / 100) * trackEl.clientWidth;
    const pxY = (pt.y / 100) * trackEl.clientHeight;
    walkerEl.style.transform = `translate3d(${pxX}px, ${pxY}px, 0) translate(-50%, -80%)`;
    if (minimapWalkerRef.current) {
      minimapWalkerRef.current.style.left = `${pt.x}%`;
    }
  }, []);

  // Preload walking GIF upfront so there's zero frame-blink on the very first walk
  useEffect(() => {
    if (typeof window === "undefined") return;
    const preloadWalk = new window.Image();
    preloadWalk.src = `${APP_BASE_PATH}/pixel-journal/backpacker-walk.gif`;
  }, []);

  // Keep walker pixel position and camera bounds synced on map mount and viewport resize
  useLayoutEffect(() => {
    if (viewMode !== "map") return;
    applyWalkerTransform(walkerPosRef.current);
    applyCameraTransform(cameraXRef.current);
    const onResize = () => {
      applyWalkerTransform(walkerPosRef.current);
      applyCameraTransform(cameraXRef.current);
    };
    window.addEventListener("resize", onResize, { passive: true });
    return () => window.removeEventListener("resize", onResize);
  }, [viewMode, applyWalkerTransform, applyCameraTransform]);

  // Reset parallax cleanly when viewing a country deck
  useEffect(() => {
    if (viewMode === "country" && sceneryBgRef.current) {
      sceneryBgRef.current.style.transform = "translate3d(0, 0, 0)";
    }
  }, [viewMode]);

  // Smooth horizontal wheel/trackpad panning on the world map when 5+ countries exist
  useEffect(() => {
    if (viewMode !== "map" || !isScrollable) return;
    const el = gridRef.current;
    if (!el) return;

    const onWheel = (event: WheelEvent) => {
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (Math.abs(delta) < 1) return;
      event.preventDefault();
      panCameraTo(targetCameraXRef.current + delta * 1.15);
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [viewMode, isScrollable, panCameraTo]);

  useEffect(() => {
    let restoreFrame = 0;
    const restoreSelection = () => {
      const params = new URLSearchParams(window.location.search);
      const resolved = resolveJournalSelection(journalData, {
        country: params.get("country") ?? undefined,
        destination: params.get("destination") ?? undefined,
        sort: "alphabetical",
      });
      setSelection(resolved);
      if (params.has("destination")) {
        setViewMode("country");
        const pos = folderPositions[resolved.countryId];
        if (pos) {
          const standPos = getFolderStandPoint(pos, worldWidthVw);
          walkerPosRef.current = standPos;
          setArrivedCountryId(resolved.countryId);
        }
      } else {
        setViewMode("map");
      }
    };
    const scheduleRestore = () => {
      cancelAnimationFrame(restoreFrame);
      restoreFrame = requestAnimationFrame(restoreSelection);
    };
    scheduleRestore();
    window.addEventListener("popstate", scheduleRestore);
    window.addEventListener("pageshow", scheduleRestore);
    return () => {
      cancelAnimationFrame(restoreFrame);
      window.removeEventListener("popstate", scheduleRestore);
      window.removeEventListener("pageshow", scheduleRestore);
    };
  }, [journalData, folderPositions, worldWidthVw]);

  useEffect(() => {
    if (viewMode !== "country") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        window.scrollTo({ top: 0, behavior: "auto" });
        setViewMode("map");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [viewMode]);

  useEffect(() => {
    return () => {
      if (walkAnimRef.current !== null) cancelAnimationFrame(walkAnimRef.current);
      if (cameraRafRef.current !== null) cancelAnimationFrame(cameraRafRef.current);
      if (openTimeoutRef.current !== null) window.clearTimeout(openTimeoutRef.current);
    };
  }, []);

  const changeSelection = useCallback(
    (next: JournalSelection, syncUrl = true) => {
      if (syncUrl) {
        const url = new URL(window.location.href);
        const selected = journalData.destinationsByCountry[next.countryId]?.find(
          (option) => option.key === next.destinationKey
        );
        url.searchParams.set("country", next.countryId);
        if (selected) url.searchParams.set("destination", selected.destination.id);
        else url.searchParams.delete("destination");
        url.searchParams.set("sort", "alphabetical");
        if (url.href !== window.location.href) window.history.pushState(null, "", url);
      }
      setSelection(next);
    },
    [journalData]
  );

  const handleActiveCityChange = useCallback(
    (nextDestKey: string, nextDestId: string) => {
      setSelection((prev) =>
        prev.destinationKey === nextDestKey ? prev : { ...prev, destinationKey: nextDestKey }
      );
      const url = new URL(window.location.href);
      url.searchParams.set("country", countryId);
      url.searchParams.set("destination", nextDestId);
      url.searchParams.set("sort", "alphabetical");
      if (url.href !== window.location.href) {
        window.history.replaceState(null, "", url);
      }
    },
    [countryId]
  );

  const walkToPoint = useCallback(
    (target: GridPoint, targetCountryId: string | null, onArrive?: () => void) => {
      if (walkAnimRef.current !== null) {
        cancelAnimationFrame(walkAnimRef.current);
        walkAnimRef.current = null;
      }
      if (openTimeoutRef.current !== null) {
        window.clearTimeout(openTimeoutRef.current);
        openTimeoutRef.current = null;
      }

      const start = walkerPosRef.current;
      const dx = target.x - start.x;
      const dy = target.y - start.y;
      // Measure real screen-space distance so walk speed stays identical regardless of world width
      const screenDx = (dx / 100) * worldWidthVw;
      const screenDist = Math.hypot(screenDx, dy);

      if (screenDist < 2.2 || reducedMotion) {
        if (Math.abs(dx) > 0.2) {
          const dir = dx >= 0 ? "right" : "left";
          facingRef.current = dir;
          setFacing(dir);
        }
        walkerPosRef.current = target;
        applyWalkerTransform(target);
        centerCameraOnPoint(target, reducedMotion ?? false);
        setIsWalking(false);
        setWalkingToCountryId(null);
        setRoutePath(null);
        if (targetCountryId) setArrivedCountryId(targetCountryId);
        onArrive?.();
        return;
      }

      const elbow: GridPoint = { x: target.x, y: start.y };
      const waypoints =
        Math.abs(screenDx) > 4 && Math.abs(dy) > 4 ? [start, elbow, target] : [start, target];
      setRoutePath(waypoints);
      setWalkingToCountryId(targetCountryId);
      setArrivedCountryId(null);
      setIsWalking(true);

      const segLengths: number[] = [];
      let totalScreenLen = 0;
      for (let i = 0; i < waypoints.length - 1; i++) {
        const sdx = ((waypoints[i + 1].x - waypoints[i].x) / 100) * worldWidthVw;
        const sdy = waypoints[i + 1].y - waypoints[i].y;
        const len = Math.hypot(sdx, sdy);
        segLengths.push(len);
        totalScreenLen += len;
      }

      const durationMs = Math.max(820, Math.min(2600, totalScreenLen * 30));
      const t0 = performance.now();
      let lastDustTime = 0;

      const step = (now: number) => {
        const elapsed = now - t0;
        const t = Math.min(1, elapsed / durationMs);
        const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
        const targetDist = eased * totalScreenLen;

        let accum = 0;
        let currentPos = target;
        let segDx = dx;
        for (let i = 0; i < segLengths.length; i++) {
          const segLen = segLengths[i];
          if (targetDist <= accum + segLen || i === segLengths.length - 1) {
            const localT = segLen > 0 ? (targetDist - accum) / segLen : 1;
            const a = waypoints[i];
            const b = waypoints[i + 1];
            currentPos = {
              x: a.x + (b.x - a.x) * localT,
              y: a.y + (b.y - a.y) * localT,
            };
            segDx = b.x - a.x;
            break;
          }
          accum += segLen;
        }

        if (Math.abs(segDx) > 0.05) {
          const nextDir = segDx >= 0 ? "right" : "left";
          if (facingRef.current !== nextDir) {
            facingRef.current = nextDir;
            spriteWrapRef.current?.classList.toggle("is-flipped", nextDir === "left");
          }
        }

        walkerPosRef.current = currentPos;
        applyWalkerTransform(currentPos);
        // Smooth camera follow tracks the chibi along the trail!
        centerCameraOnPoint(currentPos);

        if (now - lastDustTime > 200 && t < 0.92) {
          lastDustTime = now;
          const puffId = ++dustCounterRef.current;
          const puffPos = { x: currentPos.x, y: currentPos.y + 3.5 };
          setDustPuffs((prev) => [...prev.slice(-6), { id: puffId, ...puffPos }]);
          window.setTimeout(() => {
            setDustPuffs((prev) => prev.filter((p) => p.id !== puffId));
          }, 620);
        }

        if (t < 1) {
          walkAnimRef.current = requestAnimationFrame(step);
        } else {
          walkAnimRef.current = null;
          setFacing(facingRef.current);
          setIsWalking(false);
          setWalkingToCountryId(null);
          setRoutePath(null);
          if (targetCountryId) setArrivedCountryId(targetCountryId);
          onArrive?.();
        }
      };

      walkAnimRef.current = requestAnimationFrame(step);
    },
    [applyWalkerTransform, centerCameraOnPoint, reducedMotion, worldWidthVw]
  );

  const handleFolderClick = useCallback(
    (country: Country) => {
      // Prefetch country gallery + first 6 photos immediately while the chibi walks!
      prefetchCountryGallery(country.id, 6);

      const folderPt = folderPositions[country.id] ?? { x: 50, y: 54 };
      const standPt = getFolderStandPoint(folderPt, worldWidthVw);
      const countryCities = [...(journalData.destinationsByCountry[country.id] ?? [])].sort(
        (left, right) =>
          left.destination.name.localeCompare(right.destination.name, "en", {
            sensitivity: "base",
            numeric: true,
          })
      );
      const firstCityId = countryCities[0]?.destination.id;
      const nextSel = resolveJournalSelection(journalData, {
        country: country.id,
        destination: firstCityId,
        sort: "alphabetical",
      });

      walkToPoint(standPt, country.id, () => {
        changeSelection(nextSel);
        openTimeoutRef.current = window.setTimeout(() => {
          window.scrollTo({ top: 0, behavior: "auto" });
          setViewMode("country");
        }, reducedMotion ? 0 : 220);
      });
    },
    [changeSelection, folderPositions, journalData, reducedMotion, walkToPoint, worldWidthVw]
  );

  const handleWorldPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (viewMode !== "map" || !isScrollable || event.button !== 0) return;
    if ((event.target as HTMLElement).closest(".rover-folder, .hud-bar, .world-minimap, .world-pan-btn")) {
      return;
    }
    dragStateRef.current = {
      active: true,
      pointerId: event.pointerId,
      startX: event.clientX,
      startCamX: targetCameraXRef.current,
      dragged: false,
    };
  };

  const handleWorldPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || !drag.active || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    if (Math.abs(dx) > 8) {
      drag.dragged = true;
    }
    if (drag.dragged) {
      panCameraTo(drag.startCamX - dx);
    }
  };

  const handleWorldPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.dragged) {
      suppressNextClickRef.current = true;
    }
    dragStateRef.current = null;
  };

  const handleGridBackgroundClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (viewMode !== "map") return;
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if ((event.target as HTMLElement).closest(".rover-folder, .hud-bar, .world-minimap, .world-pan-btn")) {
      return;
    }
    const trackRect = cameraTrackRef.current?.getBoundingClientRect();
    if (!trackRect || trackRect.width <= 0) return;
    const minEdgeX = (5 / Math.max(100, worldWidthVw)) * 100;
    const x = Math.max(
      minEdgeX,
      Math.min(100 - minEdgeX, ((event.clientX - trackRect.left) / trackRect.width) * 100)
    );
    const y = Math.max(24, Math.min(86, ((event.clientY - trackRect.top) / trackRect.height) * 100));
    const pingId = ++dustCounterRef.current;
    setClickPing({ id: pingId, x, y });
    window.setTimeout(() => {
      setClickPing((prev) => (prev?.id === pingId ? null : prev));
    }, 650);
    walkToPoint({ x, y }, null);
  };

  const activeCountry = countries.find((c) => c.id === countryId) ?? countries[0];
  const walkingTargetCountry = countries.find((c) => c.id === walkingToCountryId);

  const activeCountryCities = useMemo(() => {
    if (!activeCountry) return [];
    return [...(destinationsByCountry[activeCountry.id] ?? [])]
      .sort((left, right) =>
        left.destination.name.localeCompare(right.destination.name, "en", {
          sensitivity: "base",
          numeric: true,
        })
      )
      .map((opt) => ({
        key: opt.key,
        id: opt.destination.id,
        name: opt.destination.name,
      }));
  }, [activeCountry, destinationsByCountry]);

  const trailPoints = useMemo(() => {
    if (!isScrollable) return "";
    return countries
      .map((c) => folderPositions[c.id])
      .filter((pt): pt is GridPoint => Boolean(pt))
      .map((pt) => `${pt.x},${pt.y}`)
      .join(" ");
  }, [countries, folderPositions, isScrollable]);

  function handleBackToMap() {
    window.scrollTo({ top: 0, behavior: "auto" });
    const url = new URL(window.location.href);
    url.searchParams.delete("destination");
    window.history.pushState(null, "", url);
    setViewMode("map");
  }

  const hudStatus = walkingTargetCountry
    ? `WALKING TO ${walkingTargetCountry.name.toUpperCase()}…`
    : isWalking
      ? "WANDERING THE MAP…"
      : isScrollable
        ? "SCROLL OR DRAG TRAIL · CLICK A FOLDER"
        : "CLICK A COUNTRY FOLDER TO TRAVEL";

  return (
    <div className="rover-app">
      {/* Shared Fixed Colorful Pixel Scenery Background (with subtle horizontal parallax for 5+ countries) */}
      <div className="scenery-backdrop" aria-hidden="true">
        <div
          ref={sceneryBgRef}
          className={`scenery-bg-layer${isScrollable && viewMode === "map" ? " is-parallax" : ""}`}
        >
          <Image
            src={`${APP_BASE_PATH}/pixel-journal/world-bg.webp`}
            alt=""
            fill
            sizes={isScrollable ? "118vw" : "100vw"}
            priority
            className="scenery-bg-img"
          />
        </div>
        <div
          className={`scenery-vignette${viewMode === "country" ? " is-gallery-mode" : ""}`}
        />
      </div>

      {/* Floating Top HUD (Transparent — Logo left, Travel Stats pill right) */}
      <header className="hud-bar">
        <div className="hud-left">
          <a
            className="site-logo-btn"
            href={`${APP_BASE_PATH}/`}
            aria-label="Tabibito — Home"
            onClick={(event) => {
              if (viewMode === "country") {
                event.preventDefault();
                handleBackToMap();
              }
            }}
          >
            <span className="site-logo-icon">
              <Image
                src={`${APP_BASE_PATH}/pixel-journal/tabibito-head-logo.svg`}
                alt="Tabibito"
                width={48}
                height={48}
                priority
                unoptimized
                className="site-logo-svg"
              />
            </span>
            <span className="site-logo-tooltip" role="tooltip">
              <strong className="site-logo-tooltip-title">Tabibito:</strong>
              <span className="site-logo-tooltip-body">
                Welcome to my travelogue. Tabibito stands for traveller in Japanese — I have been
                backpacking since 2017 and these are all my memories.
              </span>
            </span>
          </a>
        </div>

        <div className="hud-stats" aria-label="Travel totals">
          <span className="hud-stat">
            <strong>
              <AnimatedCount value={totalCountries} />
            </strong>
            <span>COUNTRIES</span>
          </span>
          <span className="hud-stat-sep" aria-hidden="true" />
          <span className="hud-stat">
            <strong>
              <AnimatedCount value={totalDestinations} />
            </strong>
            <span>PLACES</span>
          </span>
        </div>
      </header>

      <AnimatePresence initial={false} mode="wait">
        {viewMode === "map" ? (
          <motion.main
            key="world-map"
            ref={gridRef}
            className={`rover-world${isScrollable ? " is-scrollable" : ""}`}
            onPointerDown={handleWorldPointerDown}
            onPointerMove={handleWorldPointerMove}
            onPointerUp={handleWorldPointerUp}
            onPointerCancel={handleWorldPointerUp}
            onClick={handleGridBackgroundClick}
            aria-label="Interactive travel map with country folders"
            initial={false}
            animate={{ opacity: 1 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.98 }}
            transition={{ duration: reducedMotion ? 0 : 0.25 }}
          >
            {/* Horizontally Pannable World Track */}
            <div
              ref={(el) => {
                cameraTrackRef.current = el;
                if (el) {
                  applyCameraTransform(cameraXRef.current);
                  applyWalkerTransform(walkerPosRef.current);
                }
              }}
              className="world-camera-track"
              style={{ width: `${worldWidthVw}vw` }}
            >
              {/* Faint permanent trail connecting folders when 5+ countries */}
              {isScrollable && trailPoints && (
                <svg
                  className="world-trail-svg"
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <polyline className="world-trail-line" points={trailPoints} />
                </svg>
              )}

              {routePath && routePath.length >= 2 && (
                <svg
                  className="rover-route-svg"
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <polyline
                    className="rover-route-line"
                    points={routePath.map((pt) => `${pt.x},${pt.y}`).join(" ")}
                  />
                </svg>
              )}

              {clickPing && (
                <span
                  key={clickPing.id}
                  className="grid-ping"
                  style={{ left: `${clickPing.x}%`, top: `${clickPing.y}%` }}
                  aria-hidden="true"
                />
              )}

              {dustPuffs.map((puff) => (
                <span
                  key={puff.id}
                  className="walker-dust"
                  style={{ left: `${puff.x}%`, top: `${puff.y}%` }}
                  aria-hidden="true"
                />
              ))}

              {countries.map((country) => {
                const pt = folderPositions[country.id] ?? { x: 50, y: 54 };
                const count = destinationsByCountry[country.id]?.length ?? 0;
                const artPath = COUNTRY_ARTWORK[country.id];
                const isTarget = walkingToCountryId === country.id;
                const isArrived = arrivedCountryId === country.id;

                return (
                  <button
                    key={country.id}
                    type="button"
                    className={`rover-folder${isTarget ? " is-target" : ""}${isArrived ? " is-arrived" : ""}`}
                    style={{ left: `${pt.x}%`, top: `${pt.y}%` }}
                    onPointerEnter={() => prefetchCountryGallery(country.id, 3)}
                    onFocus={() => prefetchCountryGallery(country.id, 3)}
                    onClick={(event) => {
                      event.stopPropagation();
                      handleFolderClick(country);
                    }}
                    aria-label={`Walk to ${country.name} folder (${count} places)`}
                  >
                    <span className="folder-reticle" aria-hidden="true">
                      <i className="ret-tl" />
                      <i className="ret-tr" />
                      <i className="ret-bl" />
                      <i className="ret-br" />
                    </span>

                    <span className="folder-3d" aria-hidden="true">
                      <span className="folder-back">
                        <span className="folder-tab">
                          <span>{country.flag}</span>
                          <span>{country.id}</span>
                        </span>
                      </span>

                      <span className="folder-postcard">
                        {artPath ? (
                          <Image
                            src={`${APP_BASE_PATH}${artPath}`}
                            alt=""
                            fill
                            sizes="180px"
                            decoding="async"
                            className="folder-postcard-img"
                          />
                        ) : (
                          <span className="folder-postcard-fallback">{country.flag}</span>
                        )}
                      </span>

                      <span className="folder-front">
                        <span className="folder-front-stripes" />
                        <span className="folder-front-count">
                          {count} {count === 1 ? "CITY" : "CITIES"}
                        </span>
                      </span>
                    </span>

                    <span className="folder-label">
                      <strong>{country.name}</strong>
                      <span>{count} places</span>
                    </span>
                  </button>
                );
              })}

              <div
                ref={(el) => {
                  walkerElRef.current = el;
                  if (el) {
                    applyWalkerTransform(walkerPosRef.current);
                  }
                }}
                className={`walker-entity${isWalking ? " is-walking" : ""}${arrivedCountryId && !isWalking ? " is-arrived" : ""}`}
                aria-hidden="true"
              >
                <span className="walker-shadow" />
                <div
                  ref={spriteWrapRef}
                  className={`walker-sprite-wrap${facing === "left" ? " is-flipped" : ""}`}
                >
                  <Image
                    src={`${APP_BASE_PATH}/pixel-journal/${isWalking ? "backpacker-walk.gif" : "backpacker-idle.gif"}`}
                    alt=""
                    width={111}
                    height={188}
                    unoptimized
                    priority
                    className="walker-gif"
                  />
                </div>
                <span className="walker-tag">YOU</span>
              </div>
            </div>

            {/* Subtle Left / Right Pan Controls (Only shown when 5+ countries expand the trail) */}
            {isScrollable && (
              <>
                <button
                  type="button"
                  className={`world-pan-btn world-pan-left${canPanLeft ? " is-visible" : ""}`}
                  disabled={!canPanLeft}
                  onClick={(event) => {
                    event.stopPropagation();
                    const { viewportW } = getCameraBounds();
                    panCameraTo(targetCameraXRef.current - viewportW * 0.55);
                  }}
                  aria-label="Pan trail left"
                >
                  <ChevronLeft size={20} />
                </button>
                <button
                  type="button"
                  className={`world-pan-btn world-pan-right${canPanRight ? " is-visible" : ""}`}
                  disabled={!canPanRight}
                  onClick={(event) => {
                    event.stopPropagation();
                    const { viewportW } = getCameraBounds();
                    panCameraTo(targetCameraXRef.current + viewportW * 0.55);
                  }}
                  aria-label="Pan trail right"
                >
                  <ChevronRight size={20} />
                </button>
              </>
            )}

            {/* Bottom Controls: Compact Minimap (only when 5+ countries) + Status Pill */}
            <div className="bottom-hud-stack">
              {isScrollable && (
                <div className="world-minimap" role="navigation" aria-label="Trail minimap">
                  <div className="minimap-track">
                    <span ref={minimapViewportRef} className="minimap-viewport" aria-hidden="true" />
                    <span ref={minimapWalkerRef} className="minimap-walker-dot" aria-hidden="true" />
                    {countries.map((country) => {
                      const pt = folderPositions[country.id];
                      if (!pt) return null;
                      return (
                        <button
                          key={country.id}
                          type="button"
                          className={`minimap-pin${walkingToCountryId === country.id || arrivedCountryId === country.id ? " is-active" : ""}`}
                          style={{ left: `${pt.x}%` }}
                          title={country.name}
                          aria-label={`Travel to ${country.name}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            handleFolderClick(country);
                          }}
                        >
                          <span aria-hidden="true">{country.flag}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="bottom-status-pill" aria-live="polite">
                <span className={`hud-led${isWalking ? " is-moving" : ""}`} />
                <span className="hud-status-text">{hudStatus}</span>
              </div>
            </div>
          </motion.main>
        ) : (
          <main key={`country-deck-${activeCountry?.id ?? "none"}`} className="country-scene-main">
            {activeCountry ? (
              <CountryScrollDeck
                key={activeCountry.id}
                country={activeCountry}
                allCountryCities={activeCountryCities}
                initialDestinationKey={destinationKey}
                onBack={handleBackToMap}
                onActiveCityChange={handleActiveCityChange}
              />
            ) : (
              <div className="gallery-empty">
                <h3>The journey starts here</h3>
                <p>Destinations will appear as the journal grows.</p>
              </div>
            )}
          </main>
        )}
      </AnimatePresence>
    </div>
  );
}
