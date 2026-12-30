import type { Metadata } from "next";
import Link from "next/link";
import { Replay } from "./replay";

const REPO = "https://github.com/DauTayNgotNgao/Hackathon_Solana_2026";
const PROGRAM = "AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf";

export const metadata: Metadata = {
  title: "Authority Guard: lộ khoá, không mất program",
  description:
    "Authority Guard thêm time lock và guardian hậu lượng tử Falcon-512 trước upgrade authority và mint authority trên Solana.",
};

/** Lệnh của kẻ tấn công (đỏ) dừng ở bức tường Guard (trắng); quyền nằm phía sau. */
function GuardFigure() {
  return (
    <svg className="figure" viewBox="0 0 520 440" role="img" aria-label="Lệnh từ khoá bị lộ dừng lại ở Guard, không tới được upgrade authority và mint authority.">
      <path fill="#e01936" d="M0 330 262 196v40L0 352z" />
      <path fill="#8e0d22" d="M0 372 262 250v14L0 384z" />
      <path fill="#fff" d="M262 40l56-28h36v360l-56 56h-36z" />
      <path fill="#c4c8cf" d="M318 12h36v360l-36 36z" />
      <path fill="#e01936" d="M262 196l14-8v52l-14 7z" />
      <g fill="#17181b" stroke="#70747d">
        <path d="M386 96h118l14 14v70H400l-14-14z" />
        <path d="M386 228h118l14 14v70H400l-14-14z" />
      </g>
      <g className="figure-label" fill="#fff">
        <text x="402" y="133">Upgrade</text>
        <text x="402" y="157">authority</text>
        <text x="402" y="265">Mint</text>
        <text x="402" y="289">authority</text>
        <text x="0" y="268">Khoá bị lộ</text>
      </g>
      <text className="figure-label" fill="#0b0b0d" transform="translate(297 262) rotate(-90)">Guard</text>
    </svg>
  );
}

const TOOLS = [
  { name: "Migration Console", body: "Tạo Guard, chuyển quyền vào Guard và phục hồi sau sự cố, ngay trên trình duyệt.", href: "/guard/new", link: "Mở Console" },
  { name: "Guard Watcher", body: "Theo dõi Guard và báo qua Telegram hoặc Discord khi có đề xuất lạ, để guardian kịp chặn.", href: `${REPO}/tree/main/watcher`, link: "Xem code Watcher" },
  { name: "Scanner", body: "Quét program trên Solana để biết khoá nào đang giữ quyền nào. Đang hoàn thiện.", href: "/lookup", link: "Tra một program" },
  { name: "MCP gateway", body: "Cho AI agent hỏi rủi ro của một program trước khi tương tác. Bản thử, chạy trên máy của bạn.", href: `${REPO}/tree/main/mcp`, link: "Xem code MCP" },
];

export default function LandingPage() {
  return (
    <div className="landing">
      <section className="intro">
        <div>
          <h1>Lộ khoá, không mất program.</h1>
          <p className="lede">
            Authority Guard đứng trước upgrade authority và mint authority của bạn trên Solana. Lệnh đổi quyền phải chờ, và
            guardian giữ khoá hậu lượng tử Falcon-512 có thể chặn nó.
          </p>
          <div className="cta">
            <Link className="button" href="/drill">
              Chạy thử trên devnet
            </Link>
            <a className="button button-white" href={REPO} target="_blank" rel="noreferrer">
              Đọc code
            </a>
          </div>
          <p className="meta">Đang chạy trên devnet, chưa audit.</p>
        </div>
        <GuardFigure />
      </section>

      <section id="van-de">
        <h2>Ai có khoá, người đó có program</h2>
        <p className="lede">
          Upgrade authority thay được toàn bộ code của program. Mint authority in thêm được token. Nếu quyền nằm ở một ví đơn,
          một chữ ký là đủ.
        </p>
        <div className="versus">
          <div>
            <h3>Ví đơn bị lộ khoá</h3>
            <ul>
              <li>Kẻ tấn công ký một giao dịch và nắm quyền ngay.</li>
              <li>Không có thời gian để phát hiện hay phản ứng.</li>
              <li>Khoá Ed25519 của ví không chống được máy tính lượng tử đủ mạnh.</li>
            </ul>
          </div>
          <div className="versus-guard">
            <h3>Có Authority Guard</h3>
            <ul>
              <li>Lệnh của khoá bị lộ phải chờ, tối thiểu 24 giờ ở bản production.</li>
              <li>Một guardian là đủ để bật lockdown và chặn lệnh đó.</li>
              <li>Guardian ký bằng Falcon-512, loại chữ ký được thiết kế để chống máy tính lượng tử.</li>
            </ul>
          </div>
        </div>
      </section>

      <section id="ban-ghi">
        <h2>Một vụ tấn công, 93 giây trên devnet</h2>
        <p className="lede">
          Bản ghi lần diễn tập ngày 30/12/2026 bằng ví Phantom. Time lock ở bản devnet là 60 giây, guardian dùng khoá demo.
        </p>
        <Replay />
      </section>

      <section id="cach-hoat-dong">
        <h2>Từ ví đơn sang Guard</h2>
        <ol className="steps">
          <li>
            <h3>Chọn guardian</h3>
            <p>Tối đa 5 người giữ khoá riêng, dùng khoá Falcon-512 hoặc ví thường. Bạn đặt số phiếu và thời gian chờ.</p>
          </li>
          <li>
            <h3>Chuyển quyền vào Guard</h3>
            <p>Chuyển từ ví, hoặc tạo đề xuất từ vault Squads bạn đang dùng. Guard kiểm lại quyền ngay sau khi nhận.</p>
          </li>
          <li>
            <h3>Nâng cấp như thường</h3>
            <p>Operator đề xuất, chờ hết time lock rồi thực thi. Cần vá gấp thì mọi guardian cùng duyệt để chạy ngay.</p>
          </li>
          <li>
            <h3>Chặn và phục hồi</h3>
            <p>Có lệnh lạ, một guardian bật lockdown. Đủ phiếu guardian thì mở lại Guard với operator mới.</p>
          </li>
        </ol>
      </section>

      <section id="chi-phi" className="cost">
        <div>
          <h2>Chữ ký hậu lượng tử, phí như giao dịch thường</h2>
          <p className="lede">
            Falcon-512 được kiểm ngay trên chain. Mỗi lệnh của guardian vẫn gọn trong một giao dịch, dưới 14% giới hạn compute.
          </p>
          <a href={`${REPO}/blob/main/specs/authority-guard/cost-report.md`} target="_blank" rel="noreferrer">
            Xem cách đo và bảng đầy đủ
          </a>
        </div>
        <table>
          <caption>Một lệnh của guardian</caption>
          <thead>
            <tr>
              <td />
              <th scope="col">Ed25519</th>
              <th scope="col">Falcon-512</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Compute</th>
              <td>2K–9K CU</td>
              <td>169K–189K CU</td>
            </tr>
            <tr>
              <th scope="row">Cỡ giao dịch</th>
              <td>211–343 byte</td>
              <td>1.069–1.202 byte</td>
            </tr>
            <tr>
              <th scope="row">Phí cơ bản</th>
              <td>0,000005 SOL</td>
              <td>0,000005 SOL</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section id="cong-cu">
        <h2>Các công cụ quanh Guard</h2>
        <ul className="tools">
          {TOOLS.map((tool) => (
            <li key={tool.name}>
              <h3>{tool.name}</h3>
              <p>{tool.body}</p>
              {tool.href.startsWith("/") ? (
                <Link href={tool.href}>{tool.link}</Link>
              ) : (
                <a href={tool.href} target="_blank" rel="noreferrer">
                  {tool.link}
                </a>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section id="gioi-han">
        <h2>Những gì Guard chưa làm được</h2>
        <dl className="limits">
          <div>
            <dt>Chưa audit</dt>
            <dd>Guard mới chạy trên devnet. Đừng đưa quyền thật vào.</dd>
          </div>
          <div>
            <dt>Guardian phải đáng tin</dt>
            <dd>Đủ số phiếu thì nhóm guardian chuyển được quyền đi. Hãy chọn những người độc lập với nhau.</dd>
          </div>
          <div>
            <dt>Dựa vào Vector</dt>
            <dd>Việc kiểm chữ ký Falcon dùng program của Blueshift, và họ nâng cấp được program đó.</dd>
          </div>
        </dl>
        <p>
          <a href={`${REPO}/blob/main/specs/authority-guard/security-review.md`} target="_blank" rel="noreferrer">
            Đọc bản soát bảo mật của nhóm
          </a>
        </p>
      </section>

      <section className="closing">
        <h2>Thử tấn công một Guard</h2>
        <p>Bạn đóng vai kẻ tấn công, rồi đóng vai guardian. Cần một ví Solana ở devnet và ít SOL devnet.</p>
        <Link className="button button-white" href="/drill">
          Bắt đầu diễn tập
        </Link>
      </section>

      <footer className="foot">
        <a href={REPO} target="_blank" rel="noreferrer">
          GitHub
        </a>
        <a href={`https://explorer.solana.com/address/${PROGRAM}?cluster=devnet`} target="_blank" rel="noreferrer">
          Program trên devnet
        </a>
        <a href={`${REPO}/blob/main/specs/authority-guard/recovery.md`} target="_blank" rel="noreferrer">
          Quy trình phục hồi
        </a>
      </footer>
    </div>
  );
}
