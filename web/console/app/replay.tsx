"use client";

import { useState } from "react";
import { explorerTxUrl } from "@/lib/protect";

/** Lần diễn tập ngày 30/12/2026 trên devnet bằng ví Phantom. CU và giờ đọc lại từ chain. */
const RUN = [
  {
    tone: "calm",
    tab: "Bảo vệ",
    title: "Quyền vào Guard",
    body: "Dự án chuyển mint authority của mình vào Guard. Từ đây, lệnh của operator phải chờ hết time lock.",
    clock: "0:00",
    cu: "18.405",
    signature: "4K1GBzxFzvk76RqVkYR2prkrRimQBL4SY3pB1mKv7cNEGhDvqT1ke5zF8MhoVczzHZBDwVpSB8o4p4KohgShJTpx",
  },
  {
    tone: "danger",
    tab: "Tấn công",
    title: "Khoá operator bị lộ",
    body: "Kẻ tấn công dùng khoá đó đề xuất chuyển mint authority về ví của mình. Đề xuất phải nằm chờ.",
    clock: "0:10",
    cu: "9.503",
    signature: "9duKtQ9DrrZKRmCFEFBLx2BwtbeW3tHEwhG8dAkLusSkCJSeqd3ctPvVXfLe44B15eNthBdvX9paky9GWFeJMSW",
  },
  {
    tone: "locked",
    tab: "Lockdown",
    title: "Guardian khoá lại",
    body: "Năm giây sau, guardian ký lockdown bằng khoá Falcon-512. Hết giờ chờ, lệnh của kẻ tấn công vẫn bị từ chối.",
    clock: "0:15",
    cu: "168.636",
    signature: "3em6t64ZX92Dn2AXxyCkamdSErMPYNSPy6wpFkazfnUx1b69q7gBdNyP7S8RPNKrmRzzcEhKkHy3Mm2ZbzhJkRGt",
  },
  {
    tone: "locked",
    tab: "Đổi khoá",
    title: "Đề xuất khoá mới",
    body: "Guardian đề xuất mở lại Guard kèm một operator mới. Guard không cho dùng lại khoá đã lộ.",
    clock: "1:23",
    cu: "187.461",
    signature: "4zrbHBNGSAoYci986zk4tfyBvAU2goPmZ1W4syJJmBv4FAPtWafL5n2d7FJ1Z9DTq3NB5P9bxdKfWKweVnauVYAh",
  },
  {
    tone: "calm",
    tab: "Phục hồi",
    title: "Khoá lộ hết tác dụng",
    body: "Guard chạy lại với operator mới. Mint authority chưa rời Guard lúc nào.",
    clock: "1:33",
    cu: "5.890",
    signature: "5unuZNUG9cX36ACGPG3wmFFHVwVhRDN6RTc7m44jjVs6sKk54iPDzXMtEmB3L95dkk93WJPTxbZKQ9b8KCLhjj2r",
  },
] as const;

export function Replay() {
  const [index, setIndex] = useState(1);
  const step = RUN[index]!;
  return (
    <div className="replay">
      <div className="replay-steps" role="group" aria-label="Chọn thời điểm">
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
              Xem giao dịch trên explorer
            </a>
            <span>{step.cu} CU</span>
          </p>
        </div>
        <div className="clock">
          <span className="clock-time">{step.clock}</span>
          <span>tính từ giao dịch đầu tiên</span>
        </div>
      </div>
    </div>
  );
}
