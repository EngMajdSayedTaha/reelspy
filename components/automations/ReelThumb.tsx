"use client";

import { useEffect, useRef, useState } from "react";
import { Clapperboard, type LucideIcon } from "lucide-react";
import { useRetryableImage } from "@/lib/hooks/useRetryableImage";
import { cn } from "@/lib/utils";

/** A reel's cover, or an icon once Instagram's signed link has expired. */
export function ReelThumb({
  src,
  icon: Icon = Clapperboard,
  className,
}: {
  src?: string | null;
  icon?: LucideIcon;
  className?: string;
}) {
  const { retryKey, failed, onError } = useRetryableImage(src);
  const ref = useRef<HTMLImageElement>(null);
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);

  // A server-rendered image can fail before React attaches onError.
  useEffect(() => {
    const img = ref.current;
    if (src && img?.complete && img.naturalWidth === 0) setBrokenSrc(src);
  }, [src]);

  if (!src || failed || brokenSrc === src) {
    return (
      <span className={cn("flex shrink-0 items-center justify-center bg-accent-brand/10", className)}>
        <Icon className="size-5 text-accent-brand" aria-hidden />
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      key={retryKey}
      ref={ref}
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={(event) => {
        // No broken-image icon while the hook waits to retry.
        event.currentTarget.style.opacity = "0";
        onError();
      }}
      className={cn("shrink-0 object-cover", className)}
    />
  );
}
