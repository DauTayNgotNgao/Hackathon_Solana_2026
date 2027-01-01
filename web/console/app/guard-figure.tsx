import type { CSSProperties, ReactNode } from "react";

const PLATES = 12;
const TICKS = 60;

type Props = {
  /** Số guardian đang có, và số phiếu cần để mở khoá. */
  guardians?: number;
  /** Bao nhiêu guardian được tô đặc: phiếu đã có, hoặc số phiếu cần. */
  filled?: number;
  /** Guard chưa có thật trên chain: chỉ vẽ nét đứt. */
  draft?: boolean;
  locked?: boolean;
  /** Quyền đang ở đâu. */
  authority?: "none" | "outside" | "moving" | "inside";
  /** Khoá bên trái: người giữ quyền hoặc operator. */
  holder?: "none" | "active" | "blocked";
  /** Phần vòng time lock được thắp, 0–1. */
  delay?: number;
  /** Đang ký hoặc chờ mạng xác nhận. */
  busy?: boolean;
  children: ReactNode;
};

/**
 * Hình Guard vẽ theo dữ liệu của trang: cùng ngôn ngữ với cảnh 3D ở trang diễn tập (phiến giáp, vòng time lock, khoá).
 * Chỉ minh hoạ; mọi thông tin cần thiết đều có bằng chữ. Chuyển động nằm hết trong CSS.
 */
export function GuardFigure({ guardians = 0, filled = 0, draft = false, locked = false, authority = "none", holder = "none", delay = 0, busy = false, children }: Props) {
  const lit = Math.round(Math.min(1, Math.max(0, delay)) * TICKS);
  return (
    <figure className="figure" data-draft={draft} data-locked={locked} data-authority={authority} data-holder={holder} data-busy={busy}>
      <svg viewBox="-150 0 490 340" aria-hidden="true">
        <line className="fig-path" x1="-52" y1="170" x2="128" y2="170" pathLength="1" />
        <g transform="translate(170 170)">
          <circle key={`pulse-${locked}-${authority === "inside"}-${draft}`} className="fig-pulse" r="100" />
          <g className="fig-ticks">
            {Array.from({ length: TICKS }, (_, i) => (
              <path key={i} d="M-2 -160h4l-2.5 11h-4z" transform={`rotate(${i * 6})`} data-lit={i < lit} style={{ "--i": i } as CSSProperties} />
            ))}
          </g>
          <g className="fig-ring">
            {Array.from({ length: PLATES }, (_, i) => (
              <g key={i} transform={`rotate(${i * 30}) translate(0 -84)`}>
                <path className="fig-plate" d="M-22 -9h36l8 7v11h-36l-8 -7z" style={{ "--i": i } as CSSProperties} />
              </g>
            ))}
          </g>
          {Array.from({ length: guardians }, (_, i) => (
            <g key={i} transform={`rotate(${(i * 360) / guardians}) translate(0 -124)`}>
              <path className="fig-guardian" data-on={i < filled} d="M0 -10 17 8 0 1 -17 8z" style={{ "--i": i } as CSSProperties} />
            </g>
          ))}
        </g>
        <g className="fig-authority">
          <path d="M0 -34 29.4 -17v34L0 34 -29.4 17v-34z" />
          <path className="fig-authority-core" d="M0 -22 19 -11v22L0 22 -19 11v-22z" />
        </g>
        <g className="fig-key">
          <path fillRule="evenodd" d="M0 -46 22.5 -33v26L0 6 -22.5 -7v-26zM0 -33 -11.3 -26.5v13L0 -7 11.3 -13.5v-13zM-5 5H5v24h13v8H5v7h18v8H-5z" />
        </g>
      </svg>
      <figcaption>{children}</figcaption>
    </figure>
  );
}

/** Bốn ô cho bước gõ lại 4 ký tự cuối. Chỉ sáng khi cả bốn đều khớp, để người dùng vẫn phải tự đối chiếu địa chỉ. */
export function ConfirmMarks({ typed, matched }: { typed: string; matched: boolean }) {
  return (
    <span className="marks" data-matched={matched} aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <i key={i} data-on={i < typed.trim().length} />
      ))}
    </span>
  );
}
