import { useEffect, useState } from 'react';
import { api } from '../api/client';

/**
 * An image that needs the bearer token (pending submissions are not public), so it is fetched
 * with the Authorization header and shown from an object URL. Reserves its space up front from
 * the known dimensions so the grid doesn't jump as previews arrive.
 */
export function AuthImage({
  guid,
  kind,
  width,
  height,
  alt,
}: {
  guid: string;
  kind: 'media' | 'thumb';
  width: number;
  height: number;
  alt: string;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let url: string | undefined;
    let cancelled = false;
    setSrc(null);
    setFailed(false);
    api.submissionImage(guid, kind).then(
      (blob) => {
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      },
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [guid, kind]);

  if (src) return <img src={src} alt={alt} width={width} height={height} draggable={false} />;
  return (
    <span className="img-placeholder" style={{ aspectRatio: `${width} / ${height}` }} role="img" aria-label={alt}>
      {failed ? '!' : ''}
    </span>
  );
}
