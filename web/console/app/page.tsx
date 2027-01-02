import type { Metadata } from "next";
import Link from "next/link";
import { Assault } from "./assault";
import { Replay } from "./replay";

const REPO = "https://github.com/DauTayNgotNgao/Hackathon_Solana_2026";
const PROGRAM = "AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf";

export const metadata: Metadata = {
  title: "Shorline: lose a key, keep your program",
  description:
    "Shorline builds Authority Guard, which puts a time lock and post-quantum Falcon-512 guardians in front of upgrade and mint authorities on Solana.",
};

const TOOLS = [
  { name: "Shorline Console", body: "Create a Guard, move authorities into it and recover from an incident, all in the browser.", href: "/guard/new", link: "Open the Console" },
  { name: "Guard Watcher", body: "Watches your Guard and alerts you on Telegram or Discord, so guardians can stop a bad proposal in time.", href: `${REPO}/tree/main/watcher`, link: "View the Watcher code" },
  { name: "Scanner", body: "Scans Solana programs to show which key holds which authority. Still in progress.", href: "/lookup", link: "Look up a program" },
  { name: "MCP gateway", body: "Lets an AI agent check a program’s risk before interacting with it. A prototype that runs on your machine.", href: `${REPO}/tree/main/mcp`, link: "View the MCP code" },
];

export default function LandingPage() {
  return (
    <div className="landing">
      <section className="intro">
        <div className="intro-text">
          <h1>
            <span>Lose a key.</span> <span>Keep your program.</span>
          </h1>
          <p className="lede">
            Shorline’s Authority Guard stands in front of your upgrade and mint authorities on Solana. Orders have to wait, and guardians with post-quantum Falcon-512 keys can stop them.
          </p>
          <div className="cta">
            <Link className="button" href="/drill">
              Try it on devnet
            </Link>
            <a className="button button-white" href={REPO} target="_blank" rel="noreferrer">
              Read the code
            </a>
          </div>
          <p className="meta">Running on devnet. Not audited yet.</p>
        </div>
        <Assault />
      </section>

      <section id="problem">
        <h2>Whoever holds the key owns the program</h2>
        <p className="lede">
          The upgrade authority can replace all of a program’s code. The mint authority can create new tokens. When a single wallet holds them, one signature is enough.
        </p>
        <div className="versus">
          <div>
            <h3>A single wallet leaks its key</h3>
            <ul>
              <li>The attacker signs one transaction and takes over immediately.</li>
              <li>There is no time to notice or react.</li>
              <li>The wallet’s Ed25519 key would not withstand a powerful enough quantum computer.</li>
            </ul>
          </div>
          <div className="versus-guard">
            <h3>With Authority Guard</h3>
            <ul>
              <li>Orders from the leaked key have to wait, at least 24 hours in the production build.</li>
              <li>A single guardian can trigger a lockdown and stop them.</li>
              <li>Guardians can sign with Falcon-512, a signature scheme designed to resist quantum computers.</li>
            </ul>
          </div>
        </div>
      </section>

      <section id="recording">
        <h2>An attack, stopped and undone in 93 seconds</h2>
        <p className="lede">
          A recording of our devnet drill on December 30, 2026, run with a Phantom wallet. The devnet time lock is 60 seconds, and the guardian uses a public demo key.
        </p>
        <Replay />
      </section>

      <section id="how-it-works">
        <h2>From a single wallet to a Guard</h2>
        <ol className="steps">
          <li>
            <h3>Choose guardians</h3>
            <p>Up to five, each with a Falcon-512 key or a regular wallet. You set the number of votes and the delay.</p>
          </li>
          <li>
            <h3>Move your authority in</h3>
            <p>Transfer it from a wallet, or create a proposal from your existing Squads vault. The Guard checks that it really holds the authority.</p>
          </li>
          <li>
            <h3>Ship upgrades</h3>
            <p>The operator proposes, waits out the time lock, then executes. For an urgent fix, enough guardians approve and it runs right away. You choose how many, for example 2 of 3.</p>
          </li>
          <li>
            <h3>Stop and recover</h3>
            <p>If a proposal looks wrong, one guardian locks the Guard. With enough votes, guardians reopen it with a new operator key.</p>
          </li>
        </ol>
      </section>

      <section id="cost" className="cost">
        <div>
          <h2>Post-quantum signatures, same base fee</h2>
          <p className="lede">
            Falcon-512 signatures are verified on chain. Each guardian action fits in one transaction and uses less than 14% of the compute limit.
          </p>
          <a href={`${REPO}/blob/main/specs/authority-guard/cost-report.md`} target="_blank" rel="noreferrer">
            See how we measured it (in Vietnamese)
          </a>
        </div>
        <table>
          <caption>One guardian action</caption>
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
              <th scope="row">Transaction size</th>
              <td>211–343 bytes</td>
              <td>1,069–1,202 bytes</td>
            </tr>
            <tr>
              <th scope="row">Base fee</th>
              <td>0.000005 SOL</td>
              <td>0.000005 SOL</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section id="tools">
        <h2>Tools around the Guard</h2>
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

      <section id="limits">
        <h2>What to know before you rely on it</h2>
        <dl className="limits">
          <div>
            <dt>Not audited</dt>
            <dd>The Guard only runs on devnet. Don’t give it real authorities yet.</dd>
          </div>
          <div>
            <dt>One wallet can upgrade the Guard</dt>
            <dd>
              On devnet, a single team wallet can replace the Guard’s code, and with it control every authority inside. Before mainnet we plan an audit, then to make
              the Guard immutable.
            </dd>
          </div>
          <div>
            <dt>Guardians must be trustworthy</dt>
            <dd>With enough votes, guardians can move the authority elsewhere. Choose people who are independent of each other.</dd>
          </div>
          <div>
            <dt>It depends on Vector</dt>
            <dd>Falcon signatures are checked by Blueshift’s programs, which Blueshift can upgrade.</dd>
          </div>
        </dl>
        <p>
          <a href={`${REPO}/blob/main/specs/authority-guard/security-review.md`} target="_blank" rel="noreferrer">
            Read our security review (in Vietnamese)
          </a>
        </p>
      </section>

      <section className="closing">
        <h2>Attack a Guard yourself</h2>
        <p>Play the attacker, then the guardian. You need a Solana wallet set to devnet and a little devnet SOL.</p>
        <Link className="button button-white" href="/drill">
          Start the drill
        </Link>
      </section>

      <footer className="foot">
        <strong>Shorline</strong>
        <a href={REPO} target="_blank" rel="noreferrer">
          GitHub
        </a>
        <a href={`https://explorer.solana.com/address/${PROGRAM}?cluster=devnet`} target="_blank" rel="noreferrer">
          Program on devnet
        </a>
        <a href={`${REPO}/blob/main/specs/authority-guard/recovery.md`} target="_blank" rel="noreferrer">
          Recovery process (in Vietnamese)
        </a>
      </footer>
    </div>
  );
}
