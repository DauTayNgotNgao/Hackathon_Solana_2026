"use client";

import { useState } from "react";
import { explorerTxUrl } from "@/lib/protect";

/** Lần diễn tập ngày 30/12/2026 trên devnet bằng ví Phantom. CU và giờ đọc lại từ chain. */
const RUN = [
  {
    tone: "calm",
    tab: "Protect",
    title: "The Guard takes over",
    body: "The project moves its mint authority into the Guard. From now on, operator orders wait out the time lock.",
    clock: "0:00",
    cu: "18,405",
    signature: "4K1GBzxFzvk76RqVkYR2prkrRimQBL4SY3pB1mKv7cNEGhDvqT1ke5zF8MhoVczzHZBDwVpSB8o4p4KohgShJTpx",
  },
  {
    tone: "danger",
    tab: "Attack",
    title: "The operator key leaks",
    body: "The attacker uses it to propose moving the mint authority to their own wallet. The proposal has to wait.",
    clock: "0:10",
    cu: "9,503",
    signature: "9duKtQ9DrrZKRmCFEFBLx2BwtbeW3tHEwhG8dAkLusSkCJSeqd3ctPvVXfLe44B15eNthBdvX9paky9GWFeJMSW",
  },
  {
    tone: "locked",
    tab: "Lockdown",
    title: "A guardian locks it",
    body: "Five seconds later, a guardian signs a lockdown with a Falcon-512 key. When the wait ends, the attacker’s order is still rejected.",
    clock: "0:15",
    cu: "168,636",
    signature: "3em6t64ZX92Dn2AXxyCkamdSErMPYNSPy6wpFkazfnUx1b69q7gBdNyP7S8RPNKrmRzzcEhKkHy3Mm2ZbzhJkRGt",
  },
  {
    tone: "locked",
    tab: "New key",
    title: "A new operator key",
    body: "The guardian proposes reopening the Guard with a new operator. The Guard refuses to accept the leaked key again.",
    clock: "1:23",
    cu: "187,461",
    signature: "4zrbHBNGSAoYci986zk4tfyBvAU2goPmZ1W4syJJmBv4FAPtWafL5n2d7FJ1Z9DTq3NB5P9bxdKfWKweVnauVYAh",
  },
  {
    tone: "calm",
    tab: "Recover",
    title: "The leaked key is useless",
    body: "The Guard is running again with its new operator. The mint authority never left it.",
    clock: "1:33",
    cu: "5,890",
    signature: "5unuZNUG9cX36ACGPG3wmFFHVwVhRDN6RTc7m44jjVs6sKk54iPDzXMtEmB3L95dkk93WJPTxbZKQ9b8KCLhjj2r",
  },
] as const;

export function Replay() {
  const [index, setIndex] = useState(1);
  const step = RUN[index]!;
  return (
    <div className="replay">
      <div className="replay-steps" role="group" aria-label="Choose a moment">
        {RUN.map((s, i) => (
          <button key={s.tab} type="button" aria-pressed={i === index} onClick={() => setIndex(i)}>
            {s.tab}
          </button>
        ))}
      </div>
      <div className={`stage stage-${step.tone}`} aria-live="polite">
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
          <span className="clock-time">{step.clock}</span>
          <span>since the first transaction</span>
        </div>
      </div>
    </div>
  );
}
