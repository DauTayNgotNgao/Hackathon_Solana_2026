# Shorline

Protects upgrade and mint authorities on Solana from leaked keys and quantum computers.

The main product is **Authority Guard**, a program that holds authorities in place of a single wallet. Every order waits out
a time lock, and guardians with post-quantum Falcon-512 keys can block a bad order, then recover with a new key. Around it are
a web app for using the Guard, an alert bot, a scanner that finds programs controlled by a single wallet, and an MCP gateway
for AI agents.

**Running on devnet, not audited. Do not hand real authorities to the Guard.** The project was previously called Quantum Exposure.

Most of the detailed docs in this repo are in Vietnamese.

## Try the web app in 10 minutes

You need [Node.js 24](https://nodejs.org) and Git. No API key, Rust or Solana CLI required.

```bash
git clone https://github.com/DauTayNgotNgao/Hackathon_Solana_2026.git
cd Hackathon_Solana_2026/web/console
npm ci
npm run dev
```

Open http://localhost:3000. The landing page and **Look up** work right away, without a wallet.

### Set up a wallet (for Drill, Create Guard, Move authority and Recover)

1. Install [Phantom](https://phantom.com) and **create a new wallet for testing**. Do not use a wallet that holds real funds.
2. Go to Settings → Developer Settings, turn on **Testnet Mode** and choose **Solana Devnet**.
3. Get 1 devnet SOL from https://faucet.solana.com. If the faucet has hit its limit, wait or ask someone to send you some.

### Run the drill

Open http://localhost:3000/drill/, connect Phantom, then press the main button at each step:

| Button | Wallet signature? | What you should see |
| --- | --- | --- |
| Set up | Yes | The Guard is created and holds the mint authority |
| Send the attacker's proposal | Yes | "Under attack", and the time lock starts counting down |
| Trigger lockdown | No | The armour closes and the falcon lands on top |
| Try to execute (after about 60 seconds) | No | The attacker's order is rejected |
| Check the mint authority | No | "The authority is still in the Guard" |
| Propose unlock | No | "Ready to unlock" |
| Execute unlock | Yes | "A new operator is in place" |
| Try the old key | No | "The leaked key is useless" |

Do not reload the page partway through, or it will forget the Guard you are testing. The guardian on this page uses a public
demo key.

### Other pages

- **Look up:** paste a program or mint address to see which key controls it. Read-only, on mainnet.
- **Create Guard:** create your own Guard. **Save its address**, because the page does not keep it after a reload.
- **Move authority:** move the authority of a devnet program or mint into a Guard.
- **Recover:** paste a Guard address to see its state. Guardians with a regular wallet can trigger a lockdown and unlock here.
  Falcon guardians sign with the CLI in `programs/authority-guard/tools/falcon-guardian`.

### Troubleshooting

| Problem | Fix |
| --- | --- |
| "No devnet wallet found" | Install Phantom and reload the page. MetaMask has not been tested with this app |
| The wallet says it is on mainnet | Reject the request and turn Testnet Mode back on |
| Lockdown or unlock says the signature has expired | Press the button again |
| The animations do not move | On Windows: Settings → Accessibility → Visual effects → turn on Animation effects |
| PowerShell blocks `npm.ps1` | Use `npm.cmd ci` and `npm.cmd run dev`, or open Command Prompt |
| "No Scanner data yet" | This is expected. Without Scanner data, the app reads directly from the chain |

## Try the other parts

Run these from the repo root. They need no Solana network and use no Helius credits.

```bash
# MCP gateway: check a program's risk using sample data
npm --prefix mcp ci
npm --prefix mcp run demo

# Guard Watcher: three alert scenarios against a fake RPC
npm --prefix watcher ci
npm --prefix watcher test -- -t "demo offline"
```

- **Watcher with a real Guard, Telegram and Discord:** `watcher/README.md`.
- **Build and test Authority Guard** (needs WSL or Linux): `programs/authority-guard/README.md`.
- **Scanner:** the code and instructions are on the `dev/scanner` branch.

## Project parts

| Part | Folder | What it does | Development branch |
| --- | --- | --- | --- |
| 1. Scanner and AI | `scanner/` | Collects on-chain data, classifies keys, labels projects with ML and scores risk | `dev/scanner` |
| 2a. MCP gateway | `mcp/` | Lets AI agents query risk data over MCP, with x402 payments | `dev/mcp-watcher` |
| 2b. Guard Watcher | `watcher/` | Bot that watches an Authority Guard and raises an alert on unexpected proposals | `feat/watcher-*` |
| 3a. Authority Guard | `programs/authority-guard/` | On-chain program that holds authorities, with a time lock and Falcon guardians | `feat/guard-*` |
| 3b. Shorline Console | `web/console/` | Web app to look up authorities, create a Guard, move authorities, run drills and recover | `feat/console-*` |

Original proposal: https://claude.ai/artifact/8JCVNtMaHAuKnCt45kXxDa

How the parts fit together: `docs/architecture.md`. Data formats shared between them: `docs/data-contract.md`.

## Folder structure

```
.
├── scanner/                 Part 1 (Python)
├── mcp/                     Part 2a (TypeScript)
├── watcher/                 Part 2b (TypeScript)
├── programs/authority-guard Part 3a (Rust, Anchor)
├── web/console/             Part 3b (Next.js)
├── specs/                   Specs for each part: spec.md, plan.md, tasks.md
├── docs/                    Architecture, data contract, technical notes
├── local/                   Data, logs, models and secrets on each machine. Not on GitHub, except a few small result files
├── CLAUDE.md                Rules for AI, for the whole repo
└── CONTRIBUTING.md          How we work with branches, commits and PRs
```

Each part has a `README.md` (how to run it) and a `CLAUDE.md` (its own rules for AI).

## Start developing

1. Read `CONTRIBUTING.md`.
2. Branch off `main`: `git checkout -b feat/<part>-<task>`. Scanner work happens on `dev/scanner`.
3. Read the spec for your part in `specs/`, then the `README.md` in its folder.
4. Keep secrets (API keys, tokens) in `local/secrets/.env`, created from `.env.example`. Never commit them.

## Ground rules

- Target cost: 0 USD. We use the Helius Free plan, always count credits and stop at 80%.
- Never push straight to `main`. Every change goes through a pull request that someone else reads.
- Never commit `local/` (except the result files listed in `.gitignore`), `.env`, keys or tokens.
