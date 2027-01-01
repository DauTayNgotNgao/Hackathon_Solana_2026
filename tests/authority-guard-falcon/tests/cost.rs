//! Bảng chi phí của Authority Guard: CU, cỡ giao dịch, số chữ ký, phí cơ bản và rent.
//!
//! Chạy cùng một kịch bản cứu hộ hai lần: guardian là ví Ed25519 thường, rồi guardian là tài khoản
//! Vector của khoá Falcon-512. Hiệu giữa hai bên là chi phí của lớp post-quantum.
//!
//! ```bash
//! GUARD_SO=<bản production> cargo test --release --manifest-path tests/authority-guard-falcon/Cargo.toml \
//!   --test cost -- --nocapture
//! ```
//!
//! Mollusk không kiểm chữ ký Ed25519 của giao dịch, nên CU ở đây là CU của program (Guard, Vector,
//! verifier Falcon). Phí cơ bản tính theo 5.000 lamport mỗi chữ ký Ed25519, chưa có priority fee.

use authority_guard_falcon_tests::*;
use solana_account::Account;

const LAMPORTS_PER_SIGNATURE: u64 = 5_000;
const LAMPORTS_PER_SOL: f64 = 1_000_000_000.0;
/// Giới hạn CU của một giao dịch.
const TX_CU_LIMIT: u64 = 1_400_000;

/// Guardian: ví Ed25519 tự ký và tự trả phí, hoặc khoá Falcon ký qua Vector (payer là một ví Ed25519 bất kỳ).
enum Guardian {
    Ed25519(Address),
    Falcon(FalconGuardian),
}

impl Guardian {
    fn address(&self) -> Address {
        match self {
            Guardian::Ed25519(a) => *a,
            Guardian::Falcon(g) => g.address,
        }
    }
}

#[derive(Clone)]
struct Step {
    action: &'static str,
    cu: u64,
    size: usize,
    signatures: usize,
}

struct Scenario {
    env: Env,
    guardians: Vec<Guardian>,
    operator: Address,
    guard: Address,
    steps: Vec<Step>,
}

impl Scenario {
    fn new(falcon: bool) -> Self {
        let mut env = Env::new();
        let guardians: Vec<Guardian> = (0..2)
            .map(|_| {
                if falcon {
                    let g = FalconGuardian::new();
                    env.add_guardian_account(&g);
                    Guardian::Falcon(g)
                } else {
                    let a = Address::new_unique();
                    env.accounts.insert(a, Account::new(10_000_000_000, 0, &system_program()));
                    Guardian::Ed25519(a)
                }
            })
            .collect();
        let creator = Address::new_unique();
        env.accounts.insert(creator, Account::new(10_000_000_000, 0, &system_program()));
        let operator = Address::new_unique();
        env.accounts.insert(operator, Account::new(10_000_000_000, 0, &system_program()));
        let params = InitGuardParams {
            operator: key(&operator),
            guardians: guardians.iter().map(|g| key(&g.address())).collect(),
            guardian_threshold: 2,
            operator_delay: 2 * DAY,
            guardian_delay: HOUR,
            fast_track_threshold: 0,
        };
        let mut s = Self { env, guardians, operator, guard: guard_address(&creator, 0), steps: vec![] };
        s.send_as(&creator, "init_guard (2 guardian, ngưỡng 2)", &[ix_init_guard(&creator, 0, &params)]);
        s
    }

    /// Gửi một giao dịch với `payer` là fee payer và người ký, ghi lại chi phí.
    fn send_as(&mut self, payer: &Address, action: &'static str, instructions: &[Instruction]) {
        let saved = self.env.payer;
        self.env.payer = *payer;
        let sent = self.env.send(instructions);
        let signatures = signature_count(payer, instructions);
        self.env.payer = saved;
        self.record(action, &sent, signatures);
    }

    /// Guardian `i` ký `inner`: ví Ed25519 thì tự gửi, khoá Falcon thì qua Vector.
    fn guardian_sends(&mut self, i: usize, action: &'static str, inner: &[Instruction]) {
        match &self.guardians[i] {
            Guardian::Ed25519(a) => {
                let a = *a;
                self.send_as(&a, action, inner);
            }
            Guardian::Falcon(g) => {
                let instructions = self.env.falcon_instructions(g, &g.sk, inner);
                let sent = self.env.send(&instructions);
                let signatures = signature_count(&self.env.payer, &instructions);
                self.record(action, &sent, signatures);
            }
        }
    }

    fn record(&mut self, action: &'static str, sent: &Sent, signatures: usize) {
        assert!(sent.ok(), "{action}: {:?}", sent.result.program_result);
        self.steps.push(Step { action, cu: sent.result.compute_units_consumed, size: sent.legacy_size, signatures });
    }

    fn next_proposal(&self) -> (u64, Address) {
        let index = self.env.guard(&self.guard).proposal_count;
        (index, proposal_address(&self.guard, index))
    }

    /// Kịch bản: operator đề xuất, guardian approve rồi huỷ; khoá operator lộ, guardian lockdown, đề xuất
    /// chuyển program về ví an toàn, guardian thứ hai approve, hết thời gian chờ thì thực thi.
    fn run(mut self) -> Self {
        let program = Address::new_unique();
        install_program(&mut self.env, &program, &authority_address(&self.guard));
        let operator = self.operator;
        let g0 = self.guardians[0].address();
        let g1 = self.guardians[1].address();

        let (index, proposal) = self.next_proposal();
        let ix = ix_propose(&self.guard, index, &operator, &operator, &Action::Noop);
        self.send_as(&operator, "propose của operator (Ed25519)", &[ix]);
        self.guardian_sends(0, "approve", &[ix_approve(&self.guard, &proposal, &g0)]);
        self.guardian_sends(1, "cancel", &[ix_cancel(&self.guard, &proposal, &g1)]);

        self.guardian_sends(0, "lockdown", &[ix_lockdown(&self.guard, &g0)]);

        let safe = Address::new_unique();
        let (index, rescue) = self.next_proposal();
        let payer = match &self.guardians[0] {
            Guardian::Ed25519(a) => *a,
            Guardian::Falcon(_) => self.env.payer,
        };
        let action = Action::SetProgramAuthority { program: key(&program), new_authority: key(&safe) };
        self.guardian_sends(0, "propose của guardian (SetProgramAuthority)", &[ix_propose(&self.guard, index, &g0, &payer, &action)]);
        self.guardian_sends(1, "approve", &[ix_approve(&self.guard, &rescue, &g1)]);

        self.env.warp(HOUR);
        let payer = self.env.payer;
        let execute = ix_execute(&self.guard, &rescue, set_program_authority_accounts(&program, &safe));
        self.send_as(&payer, "execute SetProgramAuthority (ai gửi cũng được)", &[execute]);
        assert_eq!(programdata_authority(&self.env, &program), Some(safe));
        self
    }

    fn step(&self, action: &str, nth: usize) -> Step {
        self.steps.iter().filter(|s| s.action == action).nth(nth).cloned().expect(action)
    }
}

fn fee(signatures: usize) -> String {
    let lamports = signatures as u64 * LAMPORTS_PER_SIGNATURE;
    format!("{lamports} ({:.6} SOL)", lamports as f64 / LAMPORTS_PER_SOL)
}

fn rent(env: &Env, len: usize) -> String {
    let lamports = env.mollusk.sysvars.rent.minimum_balance(len);
    format!("{len} byte, {:.6} SOL", lamports as f64 / LAMPORTS_PER_SOL)
}

#[test]
fn cost_table_ed25519_vs_falcon_guardian() {
    let ed = Scenario::new(false).run();
    let falcon = Scenario::new(true).run();

    println!("\n| Lệnh | Guardian Ed25519: CU | Byte | Phí cơ bản (lamport) | Guardian Falcon: CU | Byte | Phí cơ bản (lamport) |");
    println!("|---|---:|---:|---|---:|---:|---|");
    let rows: [(&str, usize); 8] = [
        ("init_guard (2 guardian, ngưỡng 2)", 0),
        ("propose của operator (Ed25519)", 0),
        ("approve", 0),
        ("cancel", 0),
        ("lockdown", 0),
        ("propose của guardian (SetProgramAuthority)", 0),
        ("approve", 1),
        ("execute SetProgramAuthority (ai gửi cũng được)", 0),
    ];
    for (action, nth) in rows {
        let (a, b) = (ed.step(action, nth), falcon.step(action, nth));
        println!(
            "| {action} | {} | {} | {} | {} | {} | {} |",
            a.cu, a.size, fee(a.signatures), b.cu, b.size, fee(b.signatures)
        );
    }

    let guard_len = falcon.env.data(&falcon.guard).len();
    let proposal_len = falcon.env.data(&proposal_address(&falcon.guard, 1)).len();
    let vector_len = falcon.env.data(&falcon.guardians[0].address()).len();
    println!("\nRent (trả một lần, lấy lại được khi đóng account):");
    println!("- Guard: {}", rent(&falcon.env, guard_len));
    println!("- Proposal SetProgramAuthority: {}", rent(&falcon.env, proposal_len));
    println!("- Tài khoản Vector của một guardian Falcon: {}", rent(&falcon.env, vector_len));

    // Các bảo đảm mà bảng này dựa vào.
    for s in ed.steps.iter().chain(&falcon.steps) {
        assert!(s.cu < TX_CU_LIMIT, "{}: {} CU", s.action, s.cu);
    }
    for action in ["approve", "cancel", "lockdown"] {
        let s = falcon.step(action, 0);
        assert!(s.size <= LEGACY_TX_LIMIT, "{action} qua Falcon: {} byte", s.size);
        assert_eq!(s.signatures, 1, "{action} qua Falcon chỉ cần chữ ký Ed25519 của fee payer");
    }
    for action in ["approve", "cancel", "lockdown"] {
        assert_eq!(ed.step(action, 0).signatures, 1);
    }
}
