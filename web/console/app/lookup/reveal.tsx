"use client";

import { useEffect, useRef } from "react";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Địa chỉ vừa đọc từ chain: các ký tự chạy rồi dừng dần từ trái sang phải. Trình đọc màn hình nhận ngay giá trị thật. */
export function Reveal({ value }: { value: string }) {
  const shown = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = shown.current!;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    const start = performance.now();
    const draw = (now: number) => {
      const done = Math.floor(((now - start) / 700) * value.length);
      if (done >= value.length) {
        node.textContent = value;
        return;
      }
      let rest = "";
      for (let i = done; i < value.length; i++) rest += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
      node.textContent = value.slice(0, done) + rest;
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      node.textContent = value;
    };
  }, [value]);
  return (
    <code>
      <span className="sr-only">{value}</span>
      <span ref={shown} aria-hidden="true">
        {value}
      </span>
    </code>
  );
}
