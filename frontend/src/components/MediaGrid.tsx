import { useState } from 'react';
import type { MediaItem } from '../api/types';

function Card({ item, selected, onSelect }: { item: MediaItem; selected: boolean; onSelect: () => void }) {
  // Show the cheap still by default; swap to the animation only while hovered/focused.
  const [live, setLive] = useState(false);
  return (
    <button
      className={`card${selected ? ' card-selected' : ''}`}
      onClick={onSelect}
      onMouseEnter={() => setLive(true)}
      onMouseLeave={() => setLive(false)}
      onFocus={() => setLive(true)}
      onBlur={() => setLive(false)}
      title={item.description || item.name}
    >
      <span className="card-img">
        <img
          src={live || selected ? item.media.url : item.thumb.url}
          alt={item.description || item.name}
          width={item.thumb.width}
          height={item.thumb.height}
          loading="lazy"
          draggable={false}
        />
        {item.media.frames > 1 && <span className="badge">GIF</span>}
      </span>
      <span className="card-name">{item.name}</span>
      <span className="card-pack">
        {item.media.width}×{item.media.height}
        {item.media.frames > 1 ? ` · ${item.media.frames}f` : ''}
      </span>
    </button>
  );
}

export function MediaGrid({
  items,
  selectedGuid,
  onSelect,
}: {
  items: MediaItem[];
  selectedGuid: string | null;
  onSelect: (guid: string) => void;
}) {
  return (
    <div className="grid">
      {items.map((item) => (
        <Card key={item.guid} item={item} selected={item.guid === selectedGuid} onSelect={() => onSelect(item.guid)} />
      ))}
    </div>
  );
}
