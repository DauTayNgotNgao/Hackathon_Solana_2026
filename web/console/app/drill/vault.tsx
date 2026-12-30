"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { DrillScene, DrillView, LabelName } from "./scene";

const LABELS: LabelName[] = ["authority", "guard", "key", "blade", "guardian", "newKey"];

/** Chữ trên từng vật thể, đổi theo bước. */
function labelText(name: LabelName, step: number): string {
  switch (name) {
    case "authority": return "Mint authority";
    case "guard": return step >= 3 && step < 7 ? "Guard, locked" : "Guard";
    case "key": return step >= 7 ? "Old key" : step >= 2 ? "Leaked key" : "Operator key";
    case "blade": return "Attack";
    case "guardian": return "Guardian";
    case "newKey": return "New operator";
  }
}

/**
 * Khung diễn tập: cảnh 3D phủ cả khung, `children` là khung chữ nằm đè một bên. Cảnh chỉ minh hoạ trạng thái trang
 * truyền vào; nội dung chính vẫn nằm ở chữ, nên máy không có WebGL chỉ mất phần hình.
 */
export function Vault({ step, timeLeft, busy, breached, children }: DrillView & { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef<Partial<Record<LabelName, HTMLSpanElement | null>>>({});
  const scene = useRef<DrillScene | null>(null);
  const view = useRef<DrillView>({ step, timeLeft, busy, breached });
  const settle = useRef<(() => void) | null>(null);
  const [flat, setFlat] = useState(false);

  useEffect(() => {
    view.current = { step, timeLeft, busy, breached };
    scene.current?.set(view.current);
    settle.current?.();
  }, [step, timeLeft, busy, breached]);

  useEffect(() => {
    const el = canvas.current!;
    const wrap = box.current!;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let stopped = false;
    let cleanup = () => {};

    // three.js nặng, nên chỉ tải khi trang đã hiện.
    import("./scene")
      .then(async ({ createDrillScene }) => {
        if (stopped) return;
        const s = createDrillScene(el);
        cleanup = () => s.dispose();
        await s.prepare();
        if (stopped) return;
        scene.current = s;
        s.set(view.current);
        let frame = 0;
        let last = 0;
        let visible = false;
        let slow = 0; // thời gian trung bình mỗi khung hình, ms
        let counted = 0;

        const paint = () => {
          s.render();
          for (const name of LABELS) {
            const node = labels.current[name];
            if (!node) continue;
            const { x, y, show } = s.label(name);
            node.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
            if ((node.style.opacity === "1") !== show) node.style.opacity = show ? "1" : "0";
          }
        };
        const loop = (now: number) => {
          const elapsed = last ? now - last : 0;
          // Khung hình rớt thì chia nhỏ bước tính, để chuyển động vẫn đúng tốc độ thay vì thành quay chậm.
          const time = Math.min(0.13, elapsed / 1000);
          const parts = Math.max(1, Math.ceil(time / 0.033));
          for (let i = 0; i < parts; i++) s.step(time / parts);
          last = now;
          // Dưới khoảng 45 khung hình/giây thì giảm chất lượng một mức, rồi đo lại.
          if (elapsed > 0 && elapsed < 1000 && ++counted > 20) {
            slow += elapsed;
            if (counted === 60) {
              if (slow / 40 > 22) s.lower();
              slow = counted = 0;
            }
          }
          paint();
          frame = visible ? requestAnimationFrame(loop) : 0;
        };
        // Người chọn giảm chuyển động: mỗi lần đổi trạng thái thì hiện thẳng kết quả.
        const jump = () => {
          for (let i = 0; i < 150; i++) s.step(0.033);
          paint();
        };
        if (still) settle.current = jump;

        const resize = new ResizeObserver(() => {
          const panel = wrap.querySelector(".stage")!.getBoundingClientRect();
          const area = wrap.getBoundingClientRect();
          const beside = panel.width < area.width - 80;
          s.resize(area.width, el.clientHeight, beside ? panel.width : 0, 0);
          paint();
        });
        resize.observe(wrap);
        const seen = new IntersectionObserver(([entry]) => {
          visible = !still && entry!.isIntersecting;
          if (visible && !frame) {
            last = 0;
            frame = requestAnimationFrame(loop);
          }
        });
        seen.observe(el);
        if (still) jump();

        let from: { x: number; y: number } | null = null;
        const down = (e: PointerEvent) => {
          from = { x: e.clientX, y: e.clientY };
          el.setPointerCapture(e.pointerId);
        };
        const move = (e: PointerEvent) => {
          if (!from) return;
          s.turn(e.clientX - from.x, e.clientY - from.y);
          from = { x: e.clientX, y: e.clientY };
          if (still) paint();
        };
        const up = () => (from = null);
        el.addEventListener("pointerdown", down);
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
        cleanup = () => {
          visible = false;
          cancelAnimationFrame(frame);
          resize.disconnect();
          seen.disconnect();
          el.removeEventListener("pointerdown", down);
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
          el.removeEventListener("pointercancel", up);
          s.dispose();
          scene.current = null;
          settle.current = null;
        };
      })
      .catch(() => setFlat(true));
    return () => {
      stopped = true;
      cleanup();
    };
  }, []);

  return (
    <div className={flat ? "vault vault-flat" : "vault"} ref={box}>
      <canvas ref={canvas} aria-hidden="true" />
      <div className="vault-labels" aria-hidden="true">
        {LABELS.map((name) => (
          <span
            key={name}
            ref={(node) => {
              labels.current[name] = node;
            }}
            className={name === "blade" || (name === "key" && step >= 2) ? "hot" : undefined}
          >
            {labelText(name, step)}
          </span>
        ))}
      </div>
      {children}
    </div>
  );
}
