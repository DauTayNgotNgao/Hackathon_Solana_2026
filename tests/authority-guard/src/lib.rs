//! Công cụ test cho Authority Guard trên LiteSVM.
//!
//! Instruction được dựng bằng discriminator Anchor và Borsh, account được đọc theo offset byte ghi ở
//! docs/data-contract.md mục 3. Nhờ vậy test cũng kiểm luôn hợp đồng byte mà Guard Watcher dùng.

use std::path::PathBuf;

use borsh::BorshSerialize;
use litesvm::LiteSVM;
use sha2::{Digest, Sha256};
use solana_address::Address;
use solana_clock::Clock;
use solana_instruction::{AccountMeta, Instruction};


use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;

pub use solana_keypair::Keypair;
pub use solana_signer::Signer;

pub const PROGRAM_ID: &str = "AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf";
pub const START_TIME: i64 = 1_800_000_000;

pub const HOUR: i64 = 3_600;
pub const DAY: i64 = 24 * HOUR;

// Mã lỗi = 6000 + vị trí trong GuardError (programs/authority-guard/src/errors.rs).
pub mod err {
    pub const NOT_OPERATOR: u32 = 6000;
    pub const NOT_GUARDIAN: u32 = 6001;
    pub const NOT_ALLOWED_TO_CANCEL: u32 = 6002;
    pub const GUARD_LOCKED: u32 = 6003;
    pub const GUARD_NOT_LOCKED: u32 = 6004;
    pub const NOT_PENDING: u32 = 6005;
    pub const STALE_PROPOSAL: u32 = 6006;
    pub const TOO_EARLY: u32 = 6007;
    pub const NOT_ENOUGH_APPROVALS: u32 = 6008;
    pub const ALREADY_APPROVED: u32 = 6009;
    pub const INVALID_OPERATOR: u32 = 6010;
    pub const INVALID_GUARDIANS: u32 = 6011;
    pub const INVALID_THRESHOLD: u32 = 6012;
    pub const INVALID_OPERATOR_DELAY: u32 = 6013;
    pub const INVALID_GUARDIAN_DELAY: u32 = 6014;
    pub const ACTION_NOT_ALLOWED: u32 = 6015;
    pub const ACTION_NOT_SUPPORTED: u32 = 6016;
    /// Lỗi của Anchor khi has_one không khớp.
    pub const CONSTRAINT_HAS_ONE: u32 = 2001;
}

pub const MODE_NORMAL: u8 = 0;
pub const MODE_LOCKDOWN: u8 = 1;
pub const STATUS_PENDING: u8 = 0;
pub const STATUS_EXECUTED: u8 = 1;
pub const STATUS_CANCELLED: u8 = 2;

pub fn program_id() -> Address {
    let bytes: [u8; 32] = bs58::decode(PROGRAM_ID).into_vec().unwrap().try_into().unwrap();
    Address::new_from_array(bytes)
}

fn so_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/deploy/authority_guard.so")
}

pub fn pda(seeds: &[&[u8]]) -> Address {
    Address::find_program_address(seeds, &program_id()).0
}

pub fn guard_address(creator: &Address, guard_id: u64) -> Address {
    pda(&[b"guard", creator.as_ref(), &guard_id.to_le_bytes()])
}

pub fn authority_address(guard: &Address) -> Address {
    pda(&[b"authority", guard.as_ref()])
}

pub fn proposal_address(guard: &Address, index: u64) -> Address {
    pda(&[b"proposal", guard.as_ref(), &index.to_le_bytes()])
}

fn sighash(namespace: &str, name: &str) -> [u8; 8] {
    let hash = Sha256::digest(format!("{namespace}:{name}").as_bytes());
    hash[..8].try_into().unwrap()
}

pub fn account_discriminator(name: &str) -> [u8; 8] {
    sighash("account", name)
}

// ---- Borsh giống hệt kiểu trong program (Pubkey = 32 byte) ----

type Key = [u8; 32];

pub fn key(a: &Address) -> Key {
    a.to_bytes()
}

#[derive(BorshSerialize, Clone)]
pub struct InitGuardParams {
    pub operator: Key,
    pub guardians: Vec<Key>,
    pub guardian_threshold: u8,
    pub operator_delay: i64,
    pub guardian_delay: i64,
}

#[derive(BorshSerialize, Clone, Copy)]
pub enum TokenAuthority {
    MintTokens,
    FreezeAccount,
    PermanentDelegate,
}

#[derive(BorshSerialize, Clone, Default)]
pub struct ConfigChange {
    pub operator: Option<Key>,
    pub guardians: Option<Vec<Key>>,
    pub guardian_threshold: Option<u8>,
    pub operator_delay: Option<i64>,
    pub guardian_delay: Option<i64>,
}

#[derive(BorshSerialize, Clone)]
pub enum Action {
    Noop,
    UpgradeProgram { program: Key, buffer: Key, spill: Key },
    SetProgramAuthority { program: Key, new_authority: Key },
    SetTokenAuthority { mint: Key, authority_type: TokenAuthority, new_authority: Option<Key> },
    UpdateConfig { change: ConfigChange },
    Unlock { new_operator: Option<Key> },
}

fn ix(name: &str, args: impl BorshSerialize, accounts: Vec<AccountMeta>) -> Instruction {
    let mut data = sighash("global", name).to_vec();
    args.serialize(&mut data).unwrap();
    Instruction { program_id: program_id(), accounts, data }
}

pub fn ix_init_guard(creator: &Address, guard_id: u64, params: &InitGuardParams) -> Instruction {
    ix(
        "init_guard",
        (guard_id, params.clone()),
        vec![
            AccountMeta::new(*creator, true),
            AccountMeta::new(guard_address(creator, guard_id), false),
            AccountMeta::new_readonly(solana_sdk_ids::system_program::ID, false),
        ],
    )
}

pub fn ix_propose(guard: &Address, index: u64, proposer: &Address, payer: &Address, action: &Action) -> Instruction {
    ix(
        "propose",
        action.clone(),
        vec![
            AccountMeta::new(*guard, false),
            AccountMeta::new(proposal_address(guard, index), false),
            AccountMeta::new_readonly(*proposer, true),
            AccountMeta::new(*payer, true),
            AccountMeta::new_readonly(solana_sdk_ids::system_program::ID, false),
        ],
    )
}

pub fn ix_approve(guard: &Address, proposal: &Address, guardian: &Address) -> Instruction {
    ix(
        "approve",
        (),
        vec![
            AccountMeta::new_readonly(*guard, false),
            AccountMeta::new(*proposal, false),
            AccountMeta::new_readonly(*guardian, true),
        ],
    )
}

pub fn ix_cancel(guard: &Address, proposal: &Address, signer: &Address) -> Instruction {
    ix(
        "cancel",
        (),
        vec![
            AccountMeta::new_readonly(*guard, false),
            AccountMeta::new(*proposal, false),
            AccountMeta::new_readonly(*signer, true),
        ],
    )
}

pub fn ix_lockdown(guard: &Address, guardian: &Address) -> Instruction {
    ix(
        "lockdown",
        (),
        vec![AccountMeta::new(*guard, false), AccountMeta::new_readonly(*guardian, true)],
    )
}

pub fn ix_execute(guard: &Address, proposal: &Address) -> Instruction {
    ix(
        "execute",
        (),
        vec![
            AccountMeta::new(*guard, false),
            AccountMeta::new(*proposal, false),
            AccountMeta::new_readonly(authority_address(guard), false),
        ],
    )
}

// ---- Đọc account theo offset (docs/data-contract.md mục 3) ----

pub mod guard_offset {
    pub const CREATOR: usize = 8;
    pub const GUARD_ID: usize = 40;
    pub const OPERATOR: usize = 48;
    pub const GUARDIANS: usize = 80;
    pub const GUARDIAN_COUNT: usize = 240;
    pub const GUARDIAN_THRESHOLD: usize = 241;
    pub const OPERATOR_DELAY: usize = 242;
    pub const GUARDIAN_DELAY: usize = 250;
    pub const MODE: usize = 258;
    pub const MODE_EPOCH: usize = 259;
    pub const PROPOSAL_COUNT: usize = 263;
    pub const AUTHORITY_BUMP: usize = 271;
    pub const BUMP: usize = 272;
    pub const LEN: usize = 273;
}

pub mod proposal_offset {
    pub const GUARD: usize = 8;
    pub const INDEX: usize = 40;
    pub const PROPOSER: usize = 48;
    pub const BY_GUARDIAN: usize = 80;
    pub const MODE_EPOCH: usize = 81;
    pub const CREATED_AT: usize = 85;
    pub const ETA: usize = 93;
    pub const APPROVALS: usize = 101;
    pub const STATUS: usize = 102;
    pub const FAST_TRACK: usize = 103;
    pub const EXECUTED_AT: usize = 104;
    pub const BUMP: usize = 112;
    pub const ACTION: usize = 113;
    /// 8 + 105 byte cố định + 219 byte cho Action dài nhất.
    pub const LEN: usize = 332;
}

fn addr(d: &[u8], at: usize) -> Address {
    Address::new_from_array(d[at..at + 32].try_into().unwrap())
}
fn u64_at(d: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(d[at..at + 8].try_into().unwrap())
}
fn i64_at(d: &[u8], at: usize) -> i64 {
    i64::from_le_bytes(d[at..at + 8].try_into().unwrap())
}
fn u32_at(d: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(d[at..at + 4].try_into().unwrap())
}

#[derive(Debug, Clone)]
pub struct GuardView {
    pub creator: Address,
    pub guard_id: u64,
    pub operator: Address,
    pub guardians: Vec<Address>,
    pub guardian_threshold: u8,
    pub operator_delay: i64,
    pub guardian_delay: i64,
    pub mode: u8,
    pub mode_epoch: u32,
    pub proposal_count: u64,
    pub authority_bump: u8,
    pub bump: u8,
}

pub fn read_guard(d: &[u8]) -> GuardView {
    use guard_offset::*;
    assert_eq!(d.len(), LEN, "kích thước Guard");
    assert_eq!(d[..8], account_discriminator("Guard"));
    let count = d[GUARDIAN_COUNT] as usize;
    GuardView {
        creator: addr(d, CREATOR),
        guard_id: u64_at(d, GUARD_ID),
        operator: addr(d, OPERATOR),
        guardians: (0..count).map(|i| addr(d, GUARDIANS + 32 * i)).collect(),
        guardian_threshold: d[GUARDIAN_THRESHOLD],
        operator_delay: i64_at(d, OPERATOR_DELAY),
        guardian_delay: i64_at(d, GUARDIAN_DELAY),
        mode: d[MODE],
        mode_epoch: u32_at(d, MODE_EPOCH),
        proposal_count: u64_at(d, PROPOSAL_COUNT),
        authority_bump: d[AUTHORITY_BUMP],
        bump: d[BUMP],
    }
}

#[derive(Debug, Clone)]
pub struct ProposalView {
    pub guard: Address,
    pub index: u64,
    pub proposer: Address,
    pub by_guardian: bool,
    pub mode_epoch: u32,
    pub created_at: i64,
    pub eta: i64,
    pub approvals: u8,
    pub status: u8,
    pub fast_track: bool,
    pub executed_at: i64,
    pub bump: u8,
    pub action_tag: u8,
}

pub fn read_proposal(d: &[u8]) -> ProposalView {
    use proposal_offset::*;
    assert_eq!(d.len(), LEN, "kích thước Proposal");
    assert_eq!(d[..8], account_discriminator("Proposal"));
    ProposalView {
        guard: addr(d, GUARD),
        index: u64_at(d, INDEX),
        proposer: addr(d, PROPOSER),
        by_guardian: d[BY_GUARDIAN] == 1,
        mode_epoch: u32_at(d, MODE_EPOCH),
        created_at: i64_at(d, CREATED_AT),
        eta: i64_at(d, ETA),
        approvals: d[APPROVALS],
        status: d[STATUS],
        fast_track: d[FAST_TRACK] == 1,
        executed_at: i64_at(d, EXECUTED_AT),
        bump: d[BUMP],
        action_tag: d[ACTION],
    }
}

// ---- Môi trường LiteSVM ----

pub struct Env {
    pub svm: LiteSVM,
    pub payer: Keypair,
}

impl Env {
    pub fn new() -> Self {
        let mut svm = LiteSVM::new();
        let path = so_path();
        svm.add_program_from_file(program_id(), &path)
            .unwrap_or_else(|e| panic!("Không đọc được {}: {e}. Chạy `anchor build` trước.", path.display()));
        let payer = Keypair::new();
        svm.airdrop(&payer.pubkey(), 100_000_000_000).unwrap();
        let mut env = Env { svm, payer };
        let mut clock: Clock = env.svm.get_sysvar();
        clock.unix_timestamp = START_TIME;
        env.svm.set_sysvar(&clock);
        env
    }

    pub fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }

    pub fn warp(&mut self, seconds: i64) {
        let mut clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp += seconds;
        clock.slot += 1;
        self.svm.set_sysvar(&clock);
    }

    pub fn fund(&mut self, who: &Address) {
        self.svm.airdrop(who, 10_000_000_000).unwrap();
    }

    /// Payer luôn là người trả phí. Mỗi lần gửi đổi blockhash để giao dịch giống nhau vẫn gửi lại được.
    pub fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Result<(), TransactionError> {
        let mut all: Vec<&Keypair> = vec![&self.payer];
        all.extend_from_slice(signers);
        let tx = Transaction::new_signed_with_payer(
            ixs,
            Some(&self.payer.pubkey()),
            &all,
            self.svm.latest_blockhash(),
        );
        let result = self.svm.send_transaction(tx).map(|_| ()).map_err(|e| e.err);
        self.svm.expire_blockhash();
        result
    }

    pub fn data(&self, account: &Address) -> Vec<u8> {
        self.svm.get_account(account).expect("account không tồn tại").data
    }

    pub fn guard(&self, guard: &Address) -> GuardView {
        read_guard(&self.data(guard))
    }

    pub fn proposal(&self, proposal: &Address) -> ProposalView {
        read_proposal(&self.data(proposal))
    }
}

impl Default for Env {
    fn default() -> Self {
        Self::new()
    }
}

#[track_caller]
pub fn expect_err(result: Result<(), TransactionError>, code: u32) {
    match result {
        Ok(()) => panic!("mong lỗi {code}, nhưng giao dịch thành công"),
        Err(e) => {
            let text = format!("{e:?}");
            assert!(text.contains(&format!("Custom({code})")), "mong lỗi {code}, nhận {text}");
        }
    }
}

/// Một Guard đã tạo, cùng các khoá để thử.
pub struct Fixture {
    pub env: Env,
    pub guard: Address,
    pub operator: Keypair,
    pub guardians: Vec<Keypair>,
}

pub const OPERATOR_DELAY: i64 = 48 * HOUR;
pub const GUARDIAN_DELAY: i64 = DAY;

impl Fixture {
    pub fn new(n_guardians: usize, threshold: u8) -> Self {
        let mut env = Env::new();
        let operator = Keypair::new();
        let guardians: Vec<Keypair> = (0..n_guardians).map(|_| Keypair::new()).collect();
        let params = InitGuardParams {
            operator: key(&operator.pubkey()),
            guardians: guardians.iter().map(|g| key(&g.pubkey())).collect(),
            guardian_threshold: threshold,
            operator_delay: OPERATOR_DELAY,
            guardian_delay: GUARDIAN_DELAY,
        };
        let creator = env.payer.insecure_clone();
        env.send(&[ix_init_guard(&creator.pubkey(), 1, &params)], &[])
            .expect("init_guard");
        let guard = guard_address(&creator.pubkey(), 1);
        Fixture { env, guard, operator, guardians }
    }

    pub fn next_index(&self) -> u64 {
        self.env.guard(&self.guard).proposal_count
    }

    /// Trả về địa chỉ Proposal nếu thành công.
    pub fn propose(&mut self, proposer: &Keypair, action: Action) -> Result<Address, TransactionError> {
        let index = self.next_index();
        let payer = self.env.payer.pubkey();
        let ix = ix_propose(&self.guard, index, &proposer.pubkey(), &payer, &action);
        let proposer = proposer.insecure_clone();
        self.env.send(&[ix], &[&proposer])?;
        Ok(proposal_address(&self.guard, index))
    }

    pub fn operator_propose(&mut self, action: Action) -> Address {
        let op = self.operator.insecure_clone();
        self.propose(&op, action).expect("operator propose")
    }

    pub fn approve(&mut self, proposal: &Address, who: &Keypair) -> Result<(), TransactionError> {
        let ix = ix_approve(&self.guard, proposal, &who.pubkey());
        let who = who.insecure_clone();
        self.env.send(&[ix], &[&who])
    }

    pub fn approve_all(&mut self, proposal: &Address, upto: usize) {
        for i in 0..upto {
            let g = self.guardians[i].insecure_clone();
            self.approve(proposal, &g).expect("approve");
        }
    }

    pub fn cancel(&mut self, proposal: &Address, who: &Keypair) -> Result<(), TransactionError> {
        let ix = ix_cancel(&self.guard, proposal, &who.pubkey());
        let who = who.insecure_clone();
        self.env.send(&[ix], &[&who])
    }

    pub fn lockdown(&mut self, who: &Keypair) -> Result<(), TransactionError> {
        let ix = ix_lockdown(&self.guard, &who.pubkey());
        let who = who.insecure_clone();
        self.env.send(&[ix], &[&who])
    }

    pub fn execute(&mut self, proposal: &Address) -> Result<(), TransactionError> {
        let ix = ix_execute(&self.guard, proposal);
        self.env.send(&[ix], &[])
    }

    pub fn guardian(&self, i: usize) -> Keypair {
        self.guardians[i].insecure_clone()
    }
}
