import { useState } from 'react';

export function StoryPhoto({ url, className, priority = false }: { url: string | null; className: string; priority?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!url || failed === url) return null;
  return <div className={className}>
    <img src={url} alt="" loading={priority ? 'eager' : 'lazy'} referrerPolicy="no-referrer" onError={() => setFailed(url)} />
  </div>;
}
