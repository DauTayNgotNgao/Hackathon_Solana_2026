"use client";

import { useEffect, useRef, useState } from "react";
import { explorerTxUrl } from "@/lib/protect";

/** Lần diễn tập ngày 30/12/2026 trên devnet bằng ví Phantom. CU và giờ đọc lại từ chain. */
const RUN = [
  {
    tone: "calm",
    tab: "Protect",
    title: "The Guard takes over",
    body: "The project moves its mint authority into the Guard. From now on, operator orders wait out the time lock.",
    seconds: 0,
    cu: "18,405",
    signature: "4K1GBzxFzvk76RqVkYR2prkrRimQBL4SY3pB1mKv7cNEGhDvqT1ke5zF8MhoVczzHZBDwVpSB8o4p4KohgShJTpx",
  },
  {
    tone: "danger",
    tab: "Attack",
    title: "The operator key leaks",
    body: "The attacker uses it to propose moving the mint authority to their own wallet. The proposal has to wait.",
    seconds: 10,
    cu: "9,503",
    signature: "9duKtQ9DrrZKRmCFEFBLx2BwtbeW3tHEwhG8dAkLusSkCJSeqd3ctPvVXfLe44B15eNthBdvX9paky9GWFeJMSW",
  },
  {
    tone: "locked",
    tab: "Lockdown",
    title: "A guardian locks it",
    body: "Five seconds later, a guardian signs a lockdown with a Falcon-512 key. When the wait ends, the attacker’s order is still rejected.",
    seconds: 15,
    cu: "168,636",
    signature: "3em6t64ZX92Dn2AXxyCkamdSErMPYNSPy6wpFkazfnUx1b69q7gBdNyP7S8RPNKrmRzzcEhKkHy3Mm2ZbzhJkRGt",
  },
  {
    tone: "locked",
    tab: "New key",
    title: "A new operator key",
    body: "The guardian proposes reopening the Guard with a new operator. The Guard refuses to accept the leaked key again.",
    seconds: 83,
    cu: "187,461",
    signature: "4zrbHBNGSAoYci986zk4tfyBvAU2goPmZ1W4syJJmBv4FAPtWafL5n2d7FJ1Z9DTq3NB5P9bxdKfWKweVnauVYAh",
  },
  {
    tone: "calm",
    tab: "Recover",
    title: "The leaked key is useless",
    body: "The Guard is running again with its new operator. The mint authority never left it.",
    seconds: 93,
    cu: "5,890",
    signature: "5unuZNUG9cX36ACGPG3wmFFHVwVhRDN6RTc7m44jjVs6sKk54iPDzXMtEmB3L95dkk93WJPTxbZKQ9b8KCLhjj2r",
  },
] as const;

const STEP_MS = 3_200;

/** Đồng hồ chạy số từ mốc cũ sang mốc mới. */
function useTicking(target: number): string {
  const [value, setValue] = useState(target);
  const shown = useRef(target);
  useEffect(() => {
    const from = shown.current;
    const start = performance.now();
    const instant = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = requestAnimationFrame(function tick(now) {
      const t = instant ? 1 : Math.min(1, (now - start) / 700);
      shown.current = Math.round(from + (target - from) * (1 - (1 - t) ** 3));
      setValue(shown.current);
      if (t < 1) frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

export function Replay() {
  const [index, setIndex] = useState(1);
  const [playing, setPlaying] = useState(false);
  const step = RUN[index]!;
  const clock = useTicking(step.seconds);

  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => {
      if (index === RUN.length - 1) setPlaying(false);
      else setIndex(index + 1);
    }, STEP_MS);
    return () => clearTimeout(timer);
  }, [playing, index]);

  function play() {
    if (!playing) setIndex(0);
    setPlaying(!playing);
  }

  return (
    <div className="replay">
      <div className="replay-steps" role="group" aria-label="Choose a moment">
        {RUN.map((s, i) => (
          <button key={s.tab} type="button" aria-pressed={i === index} onClick={() => {
              setPlaying(false);
              setIndex(i);
            }}>
            {s.tab}
          </button>
        ))}
        <button type="button" className="replay-play" onClick={play}>
          {playing ? "Stop" : "Play recording"}
        </button>
      </div>
      <div className={`stage stage-${step.tone}`} aria-live="polite">
        <i key={index} className="wipe" aria-hidden="true" />
        <div className="stage-main">
          <h3>{step.title}</h3>
          <p className="stage-body">{step.body}</p>
          <p className="replay-proof">
            <a href={explorerTxUrl(step.signature, "devnet")} target="_blank" rel="noreferrer">
              View transaction
            </a>
            <span>{step.cu} CU</span>
          </p>
        </div>
        <div className="clock">
          <span className="clock-time" aria-hidden="true">{clock}</span>
          <span>{step.seconds} seconds after the first transaction</span>
        </div>
      </div>
    </div>
  );
}
