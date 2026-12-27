import { useEffect, useRef, useState } from "react";
import { checkLink } from "../../src/core/entities/linkCheck";
import { openExternalLink } from "../../src/ui/externalLink";
import { pageNews } from "./page";

const BACK = { key: "ArrowLeft", keyCode: 37 };
const ON = { key: "ArrowRight", keyCode: 39 };

/**
 * A page an agent made. It runs, but in a sandbox: it gets no hold of the
 * app, and what it says is only believed as far as `pageNews` goes.
 */
export function PageFrame({ address, name }: { address: string; name: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const room = useSize(box);
  const [needed, setNeeded] = useState({ width: 0, whenRoomIs: 0 });
  const [takesKeys, setTakesKeys] = useState(false);
  const [link, setLink] = useState<string | null>(null);

  useEffect(() => {
    const hear = ({ source, data }: MessageEvent) => {
      if (source !== frame.current?.contentWindow) return;
      const news = pageNews(data);
      if (news.takesKeys) setTakesKeys(true);
      if (news.link) setLink(news.link);
      const { width } = news;
      if (!width) return;
      // Once for each size of the screen: a page that always wants to be
      // wider than it is would otherwise grow forever.
      setNeeded((known) =>
        known.whenRoomIs === room.width ? known : { width, whenRoomIs: room.width },
      );
    };
    window.addEventListener("message", hear);
    return () => window.removeEventListener("message", hear);
  }, [room.width]);

  const press = (key: typeof ON) =>
    // To whatever is in the frame, since a sandboxed page has no address.
    frame.current?.contentWindow?.postMessage(key, "*");

  const isMeasured = needed.whenRoomIs === room.width;
  const width = isMeasured ? Math.max(needed.width, room.width) : room.width;
  const scale = width > 0 ? room.width / width : 1;
  return (
    <>
      <div className="page" ref={box}>
        {room.width > 0 && (
          <iframe
            ref={frame}
            title={name}
            src={address}
            sandbox="allow-scripts allow-forms"
            style={{
              width,
              height: room.height / scale,
              transform: `scale(${scale})`,
            }}
          />
        )}
      </div>
      {link && <LeavingFor address={link} onDone={() => setLink(null)} />}
      {takesKeys && (
        <nav className="turn">
          <button type="button" aria-label="Previous" onClick={() => press(BACK)}>
            ‹
          </button>
          <button type="button" aria-label="Next" onClick={() => press(ON)}>
            ›
          </button>
        </nav>
      )}
    </>
  );
}

/** Asked first, because a page can also say this without having been tapped. */
function LeavingFor({ address, onDone }: { address: string; onDone: () => void }) {
  const check = checkLink(address);
  if (!check) return null;
  return (
    <div className="leaving">
      <button
        type="button"
        onClick={() => {
          onDone();
          openExternalLink(check.href);
        }}
      >
        Open {check.host} in browser
      </button>
      <button type="button" className="quiet" onClick={onDone}>
        Stay here
      </button>
    </div>
  );
}

function useSize(box: React.RefObject<HTMLElement>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([{ contentRect }]) =>
      setSize({ width: contentRect.width, height: contentRect.height }),
    );
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [box]);
  return size;
}
