//! Công cụ test cho Authority Guard trên LiteSVM.
//!
//! Instruction được dựng bằng discriminator Anchor và Borsh, account được đọc theo offset byte ghi ở
//! docs/data-contract.md mục 3. Nhờ vậy test cũng kiểm luôn hợp đồng byte mà Guard Watcher dùng.

use std::path::PathBuf;

use borsh::BorshSerialize;
use litesvm::LiteSVM;
use sha2::{Digest, Sha256};
pub use solana_address::Address;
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
    pub const NOT_CURRENT_AUTHORITY: u32 = 6018;
    pub const INVALID_TARGET_ACCOUNT: u32 = 6019;
    pub const MISSING_ACCOUNT: u32 = 6020;
    pub const BUFFER_NOT_FROZEN: u32 = 6021;
    pub const AUTHORITY_NOT_CHANGED: u32 = 6022;
    pub const UNLOCK_NEEDS_NEW_OPERATOR: u32 = 6023;
    pub const INVALID_FAST_TRACK_THRESHOLD: u32 = 6024;
    /// Lỗi của Anchor khi has_one không khớp.
    pub const CONSTRAINT_HAS_ONE: u32 = 2001;
    /// Lỗi của Anchor khi account không đúng địa chỉ yêu cầu.
    pub const CONSTRAINT_ADDRESS: u32 = 2012;
    /// Lỗi của Anchor khi account Signer không ký.
    pub const ACCOUNT_NOT_SIGNER: u32 = 3010;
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

/// `GUARD_SO` trỏ tới bản build khác; mặc định là `target/deploy`.
fn so_path() -> PathBuf {
    if let Some(path) = std::env::var_os("GUARD_SO") {
        return path.into();
    }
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
    pub fast_track_threshold: u8,
}

#[derive(BorshSerialize, Clone, Copy, Debug)]
pub enum TokenAuthority {
    MintTokens,
    FreezeAccount,
    PermanentDelegate,
    CloseMint,
    TransferFeeConfig,
    WithheldWithdraw,
    InterestRate,
    TransferHookProgramId,
    MetadataPointer,
    GroupPointer,
    GroupMemberPointer,
    ScaledUiAmount,
    Pause,
    ConfidentialTransferMint,
    ConfidentialTransferFeeConfig,
    PermissionedBurn,
    TokenMetadata,
    TokenGroup,
}

#[derive(BorshSerialize, Clone, Default)]
pub struct ConfigChange {
    pub operator: Option<Key>,
    pub guardians: Option<Vec<Key>>,
    pub guardian_threshold: Option<u8>,
    pub operator_delay: Option<i64>,
    pub guardian_delay: Option<i64>,
    pub fast_track_threshold: Option<u8>,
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
    pub const FAST_TRACK_THRESHOLD: usize = 273;
    pub const LEN: usize = 274;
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
    /// 8 + 105 byte cố định + 221 byte cho Action dài nhất.
    pub const LEN: usize = 334;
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
    pub fast_track_threshold: u8,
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
        fast_track_threshold: d[FAST_TRACK_THRESHOLD],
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

    /// Tiến thời gian `seconds` giây và sang slot kế tiếp (code vừa nâng cấp chỉ chạy được từ slot sau).
    pub fn warp(&mut self, seconds: i64) {
        let slot = self.svm.get_sysvar::<Clock>().slot;
        self.svm.warp_to_slot(slot + 1);
        let mut clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp += seconds;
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

    /// Ghi đè dữ liệu và owner của một account (dựng account giả trong test bảo mật).
    pub fn set_data(&mut self, account: &Address, owner: &Address, data: Vec<u8>) {
        put(self, account, owner, data, false);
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
        Self::with_fast_track(n_guardians, threshold, 0)
    }

    pub fn with_fast_track(n_guardians: usize, threshold: u8, fast_track_threshold: u8) -> Self {
        let mut env = Env::new();
        let operator = Keypair::new();
        let guardians: Vec<Keypair> = (0..n_guardians).map(|_| Keypair::new()).collect();
        let params = InitGuardParams {
            operator: key(&operator.pubkey()),
            guardians: guardians.iter().map(|g| key(&g.pubkey())).collect(),
            guardian_threshold: threshold,
            operator_delay: OPERATOR_DELAY,
            guardian_delay: GUARDIAN_DELAY,
            fast_track_threshold,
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

// ================= Đợt 2: program upgradeable, buffer, mint =================

pub const LOADER_V3: &str = "BPFLoaderUpgradeab1e11111111111111111111111";
pub const TOKEN_PROGRAM: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
pub const TOKEN_2022_PROGRAM: &str = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
pub const MEMO_PROGRAM: &str = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

pub fn addr_of(base58: &str) -> Address {
    let bytes: [u8; 32] = bs58::decode(base58).into_vec().unwrap().try_into().unwrap();
    Address::new_from_array(bytes)
}

pub fn loader() -> Address {
    addr_of(LOADER_V3)
}

pub fn programdata_address(program: &Address) -> Address {
    Address::find_program_address(&[program.as_ref()], &loader()).0
}

/// Account cần truyền thêm cho execute UpgradeProgram, theo thứ tự bất kỳ.
pub fn upgrade_accounts(program: &Address, buffer: &Address, spill: &Address) -> Vec<AccountMeta> {
    vec![
        AccountMeta::new(*program, false),
        AccountMeta::new(programdata_address(program), false),
        AccountMeta::new(*buffer, false),
        AccountMeta::new(*spill, false),
        AccountMeta::new_readonly(solana_sdk_ids::sysvar::rent::ID, false),
        AccountMeta::new_readonly(solana_sdk_ids::sysvar::clock::ID, false),
        AccountMeta::new_readonly(loader(), false),
    ]
}

const BIG: u64 = 1_000_000_000_000;

fn put(env: &mut Env, at: &Address, owner: &Address, data: Vec<u8>, executable: bool) {
    let account = solana_account::Account { lamports: BIG, data, owner: *owner, executable, rent_epoch: 0 };
    env.svm.set_account(*at, account).unwrap();
}

/// ELF của một program có sẵn trong LiteSVM (loader v2 hoặc v3).
pub fn program_elf(env: &Env, program: &Address) -> Vec<u8> {
    let account = env.svm.get_account(program).expect("program có sẵn trong LiteSVM");
    if account.owner == loader() {
        env.data(&programdata_address(program))[45..].to_vec()
    } else {
        account.data
    }
}

/// Dựng một program upgradeable: programdata (slot 0, authority, ELF, chừa chỗ tới max_len) rồi account program.
pub fn install_upgradeable(env: &mut Env, program: &Address, elf: &[u8], authority: Option<&Address>, max_len: usize) {
    let programdata = programdata_address(program);
    let mut data = 3u32.to_le_bytes().to_vec();
    data.extend_from_slice(&0u64.to_le_bytes());
    match authority {
        Some(a) => {
            data.push(1);
            data.extend_from_slice(a.as_ref());
        }
        None => {
            data.push(0);
            data.extend_from_slice(&[0; 32]);
        }
    }
    data.extend_from_slice(elf);
    data.resize(45 + max_len.max(elf.len()), 0);
    put(env, &programdata, &loader(), data, false);

    let mut program_data = 2u32.to_le_bytes().to_vec();
    program_data.extend_from_slice(programdata.as_ref());
    put(env, program, &loader(), program_data, true);
}

/// Buffer của loader v3 chứa ELF mới.
pub fn write_buffer(env: &mut Env, buffer: &Address, authority: Option<&Address>, elf: &[u8]) {
    let mut data = 1u32.to_le_bytes().to_vec();
    match authority {
        Some(a) => {
            data.push(1);
            data.extend_from_slice(a.as_ref());
        }
        None => {
            data.push(0);
            data.extend_from_slice(&[0; 32]);
        }
    }
    data.extend_from_slice(elf);
    put(env, buffer, &loader(), data, false);
}

/// Upgrade authority đọc từ ProgramData (byte 12 là tag Option, 13..45 là khoá).
pub fn programdata_authority(env: &Env, program: &Address) -> Option<Address> {
    let data = env.data(&programdata_address(program));
    (data[12] == 1).then(|| Address::new_from_array(data[13..45].try_into().unwrap()))
}

fn spl_coption(key: Option<&Address>) -> Vec<u8> {
    let mut out = Vec::with_capacity(36);
    match key {
        Some(k) => {
            out.extend_from_slice(&1u32.to_le_bytes());
            out.extend_from_slice(k.as_ref());
        }
        None => out.extend_from_slice(&[0; 36]),
    }
    out
}

/// Mint SPL Token hoặc Token-2022. `permanent_delegate = Some(..)` thêm extension PermanentDelegate (chỉ Token-2022).
pub fn create_mint(
    env: &mut Env,
    mint: &Address,
    token_program: &Address,
    mint_authority: Option<&Address>,
    freeze_authority: Option<&Address>,
    permanent_delegate: Option<Option<&Address>>,
) {
    let mut data = spl_coption(mint_authority);
    data.extend_from_slice(&0u64.to_le_bytes()); // supply
    data.push(6); // decimals
    data.push(1); // is_initialized
    data.extend_from_slice(&spl_coption(freeze_authority));
    if let Some(delegate) = permanent_delegate {
        data.resize(165, 0);
        data.push(1); // AccountType::Mint
        data.extend_from_slice(&12u16.to_le_bytes()); // ExtensionType::PermanentDelegate
        data.extend_from_slice(&32u16.to_le_bytes());
        data.extend_from_slice(delegate.map(|d| d.to_bytes()).unwrap_or([0; 32]).as_ref());
    }
    put(env, mint, token_program, data, false);
}

/// Mint Token-2022 với các extension cho trước: (loại extension, dữ liệu thô đúng kích thước).
pub fn create_mint_2022(env: &mut Env, mint: &Address, mint_authority: Option<&Address>, extensions: &[(u16, Vec<u8>)]) {
    let mut data = spl_coption(mint_authority);
    data.extend_from_slice(&0u64.to_le_bytes()); // supply
    data.push(6); // decimals
    data.push(1); // is_initialized
    data.extend_from_slice(&spl_coption(None));
    data.resize(165, 0);
    data.push(1); // AccountType::Mint
    for (kind, value) in extensions {
        data.extend_from_slice(&kind.to_le_bytes());
        data.extend_from_slice(&(value.len() as u16).to_le_bytes());
        data.extend_from_slice(value);
    }
    put(env, mint, &addr_of(TOKEN_2022_PROGRAM), data, false);
}

/// 32 byte authority trong extension `kind` của mint, ở vị trí `offset` của phần dữ liệu.
pub fn extension_authority(env: &Env, mint: &Address, kind: u16, offset: usize) -> Option<Address> {
    let d = env.data(mint);
    let mut at = 166;
    while at + 4 <= d.len() {
        let k = u16::from_le_bytes([d[at], d[at + 1]]);
        let len = u16::from_le_bytes([d[at + 2], d[at + 3]]) as usize;
        if k == kind {
            let key: [u8; 32] = d[at + 4 + offset..at + 36 + offset].try_into().unwrap();
            return (key != [0; 32]).then(|| Address::new_from_array(key));
        }
        at += 4 + len;
    }
    panic!("mint không có extension {kind}");
}

/// Đọc lại authority của mint: 0 MintTokens, 1 FreezeAccount, 8 PermanentDelegate.
pub fn mint_authority(env: &Env, mint: &Address, kind: TokenAuthority) -> Option<Address> {
    let d = env.data(mint);
    let read = |at: usize| {
        (u32::from_le_bytes(d[at..at + 4].try_into().unwrap()) == 1)
            .then(|| Address::new_from_array(d[at + 4..at + 36].try_into().unwrap()))
    };
    match kind {
        TokenAuthority::MintTokens => read(0),
        TokenAuthority::FreezeAccount => read(46),
        TokenAuthority::PermanentDelegate => {
            // Extension đầu tiên ngay sau byte loại account.
            assert_eq!(u16::from_le_bytes([d[166], d[167]]), 12);
            let key: [u8; 32] = d[170..202].try_into().unwrap();
            (key != [0; 32]).then(|| Address::new_from_array(key))
        }
        _ => panic!("quyền trong extension khác: dùng extension_authority"),
    }
}

pub fn ix_adopt_program(guard: &Address, program: &Address, current: &Address, current_signs: bool) -> Instruction {
    ix(
        "adopt_program",
        (),
        vec![
            AccountMeta::new_readonly(*guard, false),
            AccountMeta::new_readonly(*program, false),
            AccountMeta::new(programdata_address(program), false),
            AccountMeta::new_readonly(*current, current_signs),
            AccountMeta::new_readonly(authority_address(guard), false),
            AccountMeta::new_readonly(loader(), false),
        ],
    )
}

pub fn ix_adopt_mint(guard: &Address, mint: &Address, current: &Address, token_program: &Address, kind: TokenAuthority) -> Instruction {
    ix(
        "adopt_mint",
        kind,
        vec![
            AccountMeta::new_readonly(*guard, false),
            AccountMeta::new(*mint, false),
            AccountMeta::new_readonly(*current, true),
            AccountMeta::new_readonly(authority_address(guard), false),
            AccountMeta::new_readonly(*token_program, false),
        ],
    )
}

impl Fixture {
    /// propose kèm account thêm (buffer cho UpgradeProgram).
    pub fn propose_with(&mut self, proposer: &Keypair, action: Action, extra: Vec<AccountMeta>) -> Result<Address, TransactionError> {
        let index = self.next_index();
        let payer = self.env.payer.pubkey();
        let mut ix = ix_propose(&self.guard, index, &proposer.pubkey(), &payer, &action);
        ix.accounts.extend(extra);
        let proposer = proposer.insecure_clone();
        self.env.send(&[ix], &[&proposer])?;
        Ok(proposal_address(&self.guard, index))
    }

    /// execute kèm account cho CPI. `signers` dùng khi người nhận quyền cùng ký (SetAuthorityChecked).
    pub fn execute_with(&mut self, proposal: &Address, extra: Vec<AccountMeta>, signers: &[&Keypair]) -> Result<(), TransactionError> {
        let mut ix = ix_execute(&self.guard, proposal);
        ix.accounts.extend(extra);
        self.env.send(&[ix], signers)
    }

    pub fn authority(&self) -> Address {
        authority_address(&self.guard)
    }
}
