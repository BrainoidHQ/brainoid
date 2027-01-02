import type { StoredFile } from '@brainoid/drive-contract';
import { formatLength } from '@brainoid/shared-web/parts/format.ts';
import { type ReactNode, useState } from 'react';
import { Link, useLocation } from 'react-router';

/** 一覧に並ぶ、1つのファイル。画像は見た目だけを、録音は名前と長さを出す。 */

interface TileProps {
  file: StoredFile;
  /** 入っているプロジェクトの名前。いくつものプロジェクトのものが並ぶときだけ出す。 */
  home: string | undefined;
  /** 選んでいる途中でなければnull。 */
  isChosen: boolean | null;
  onChoose(): void;
  /** 見本を読めなかった。 */
  onBroken(): void;
}

export function Tile({ file, home, isChosen, onChoose, onBroken }: TileProps) {
  const { search } = useLocation();
  const looks = ['tile', file.kind, isChosen ? 'chosen' : ''].join(' ').trim();
  const tag = home !== undefined && <span className="tag">{home}</span>;
  const shown =
    file.kind === 'image' ? (
      <>
        <Photo file={file} onBroken={onBroken} />
        {tag}
      </>
    ) : (
      <Sound file={file} tag={tag} />
    );
  if (isChosen === null) {
    return (
      <Link className={looks} to={`/files/${file.id}`} state={{ from: search }}>
        {shown}
      </Link>
    );
  }
  return (
    <button
      type="button"
      className={looks}
      aria-pressed={isChosen}
      disabled={!file.mayTrash}
      onClick={onChoose}
    >
      {shown}
      {file.mayTrash && <Mark isOn={isChosen} />}
    </button>
  );
}

function Photo({ file, onBroken }: { file: StoredFile; onBroken(): void }) {
  const [broken, setBroken] = useState<string | null>(null);
  const url = file.thumbUrl;
  if (!url || broken === url) return <span className="name">{file.name}</span>;
  return (
    <img
      src={url}
      alt={file.name}
      loading="lazy"
      decoding="async"
      onError={() => {
        setBroken(url);
        onBroken();
      }}
    />
  );
}

const Sound = ({ file: { name, seconds }, tag }: { file: StoredFile; tag: ReactNode }) => (
  <>
    <Wave />
    <span>
      <span className="name">{name}</span>
      {seconds !== null && <small>{formatLength(seconds)}</small>}
      {tag}
    </span>
  </>
);

/** 録音の印。本当の波の形ではない。 */
const WAVE = [6, 12, 22, 30, 16, 10, 26, 34, 20, 12, 28, 18, 8, 14, 24, 32, 22, 12, 6, 10];
const Wave = () => (
  <svg className="wave" viewBox="0 0 120 36" preserveAspectRatio="none" aria-hidden="true">
    {WAVE.map((height, index) => (
      <rect
        // biome-ignore lint/suspicious/noArrayIndexKey: 並びは変わらない
        key={index}
        x={index * 6 + 1.5}
        y={18 - height / 2}
        width="3"
        height={height}
        rx="1.5"
        fill="currentColor"
      />
    ))}
  </svg>
);

const Mark = ({ isOn }: { isOn: boolean }): ReactNode => (
  <svg className="mark" viewBox="0 0 24 24" aria-hidden="true">
    {isOn && <path d="m7 12.5 3.5 3.5L17.5 8.5" />}
  </svg>
);
