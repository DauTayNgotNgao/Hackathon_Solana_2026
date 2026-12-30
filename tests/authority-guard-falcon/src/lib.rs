//! Authority Guard với guardian Falcon-512 thật, chạy trên Mollusk.
//!
//! Guardian là tài khoản Vector của một khoá Falcon-512. Giao dịch của guardian gồm `Verify` (chữ ký
//! Falcon, kiểm bởi verifier `Fa1con512…`), `Advance` (đổi nonce) và `Passthrough` (Vector gọi Guard với
//! PDA của mình làm signer). Chữ ký Falcon được kiểm thật; chữ ký Ed25519 của giao dịch thì Mollusk không
//! kiểm, nên operator và payer ở đây chỉ là địa chỉ.
//!
//! Cần trước khi chạy: `anchor build` (Guard) và `./build-fixtures.sh` (verifier Falcon-512).

use std::collections::HashMap;
use std::path::PathBuf;

use borsh::BorshSerialize;
use mollusk_svm::{
    program::{
        create_keyed_account_for_builtin_program, create_program_account_loader_v3, keyed_account_for_system_program,
        loader_keys,
    },
    result::types::{TransactionProgramResult, TransactionResult},
    Mollusk,
};
use pqcrypto_falcon::falcon512;
use pqcrypto_traits::sign::{DetachedSignature, PublicKey as _};
use sha2::{Digest, Sha256};
use solana_account::Account;
pub use solana_address::Address;
pub use solana_instruction::{AccountMeta, Instruction};
use solana_program_error::ProgramError;
use vector_falcon512::{Falcon512, ID as FALCON512};
use vector_signer::{execute, find_vector_pda, Account as Vector, Options, DEFAULT_VALID_SLOTS, ID as VECTOR};
use vector_testing::{account_len, build_vector_account, load_vector, NONCE};

pub const GUARD_PROGRAM: &str = "AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf";
pub const START_TIME: i64 = 1_800_000_000;
pub const HOUR: i64 = 3_600;
pub const DAY: i64 = 24 * HOUR;
/// Giới hạn của giao dịch legacy/v0 hiện chạy trên mainnet.
pub const LEGACY_TX_LIMIT: usize = 1_232;

pub const MODE_NORMAL: u8 = 0;
pub const MODE_LOCKDOWN: u8 = 1;
pub const STATUS_PENDING: u8 = 0;
pub const STATUS_EXECUTED: u8 = 1;

pub mod err {
    pub const NOT_GUARDIAN: u32 = 6001;
    pub const GUARD_LOCKED: u32 = 6003;
    pub const STALE_PROPOSAL: u32 = 6006;
    pub const TOO_EARLY: u32 = 6007;
    pub const ALREADY_APPROVED: u32 = 6009;
}

pub fn guard_program() -> Address {
    GUARD_PROGRAM.parse().unwrap()
}

fn pda(seeds: &[&[u8]]) -> Address {
    Address::find_program_address(seeds, &guard_program()).0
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

// ---- Borsh giống hệt kiểu trong program ----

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
    let mut data = Sha256::digest(format!("global:{name}").as_bytes())[..8].to_vec();
    args.serialize(&mut data).unwrap();
    Instruction { program_id: guard_program(), accounts, data }
}

pub fn system_program() -> Address {
    keyed_account_for_system_program().0
}

pub fn ix_init_guard(creator: &Address, guard_id: u64, params: &InitGuardParams) -> Instruction {
    ix(
        "init_guard",
        (guard_id, params.clone()),
        vec![
            AccountMeta::new(*creator, true),
            AccountMeta::new(guard_address(creator, guard_id), false),
            AccountMeta::new_readonly(system_program(), false),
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
            AccountMeta::new_readonly(system_program(), false),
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
    ix("lockdown", (), vec![AccountMeta::new(*guard, false), AccountMeta::new_readonly(*guardian, true)])
}

pub fn ix_execute(guard: &Address, proposal: &Address, extra: Vec<AccountMeta>) -> Instruction {
    let mut accounts = vec![
        AccountMeta::new(*guard, false),
        AccountMeta::new(*proposal, false),
        AccountMeta::new_readonly(authority_address(guard), false),
    ];
    accounts.extend(extra);
    ix("execute", (), accounts)
}

// ---- Đọc account theo offset ở docs/data-contract.md mục 3 ----

pub struct GuardView {
    pub mode: u8,
    pub mode_epoch: u32,
    pub proposal_count: u64,
}

pub struct ProposalView {
    pub by_guardian: bool,
    pub approvals: u8,
    pub status: u8,
    pub fast_track: bool,
}

// ---- Khoá Falcon và tài khoản Vector ----

/// Một guardian: khoá Falcon-512 và địa chỉ tài khoản Vector của nó.
pub struct FalconGuardian {
    pub sk: falcon512::SecretKey,
    pub key: Falcon512,
    pub identity: Vec<u8>,
    pub address: Address,
}

impl FalconGuardian {
    pub fn new() -> Self {
        let (pk, sk) = falcon512::keypair();
        let wire: &[u8; 897] = pk.as_bytes().try_into().unwrap();
        let identity = vector_falcon512::prepare(wire).unwrap().to_vec();
        let (address, _) = find_vector_pda(&FALCON512, &identity);
        Self { sk, key: Falcon512::try_from(wire).unwrap(), identity, address }
    }
}

impl Default for FalconGuardian {
    fn default() -> Self {
        Self::new()
    }
}

/// Kết quả một giao dịch, kèm cỡ (byte) nếu gửi dạng giao dịch legacy.
pub struct Sent {
    pub result: TransactionResult,
    pub legacy_size: usize,
}

impl Sent {
    pub fn ok(&self) -> bool {
        self.result.program_result == TransactionProgramResult::Success
    }

    pub fn custom_error(&self) -> Option<u32> {
        match &self.result.program_result {
            TransactionProgramResult::Failure(_, ProgramError::Custom(code)) => Some(*code),
            _ => None,
        }
    }
}

pub struct Env {
    pub mollusk: Mollusk,
    pub accounts: HashMap<Address, Account>,
    pub payer: Address,
}

fn fixture(path: &str) -> Vec<u8> {
    let full = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(path);
    std::fs::read(&full).unwrap_or_else(|_| {
        panic!("thiếu {}: chạy `anchor build` và `tests/authority-guard-falcon/build-fixtures.sh` trước", full.display())
    })
}

impl Env {
    pub fn new() -> Self {
        let mut mollusk = Mollusk::default();
        // GUARD_SO: đo một bản build khác (ví dụ bản production) thay cho bản của `anchor build`.
        let guard_elf = match std::env::var("GUARD_SO") {
            Ok(path) => std::fs::read(&path).unwrap_or_else(|_| panic!("không đọc được GUARD_SO={path}")),
            Err(_) => fixture("../../target/deploy/authority_guard.so"),
        };
        mollusk.add_program_with_loader_and_elf(&guard_program(), &loader_keys::LOADER_V3, &guard_elf);
        mollusk.add_program_with_loader_and_elf(
            &FALCON512,
            &loader_keys::LOADER_V3,
            &fixture("../../target/vendor/vector-falcon512/target/deploy/vector_falcon512_program.so"),
        );
        load_vector(&mut mollusk);
        // Cao nhất cho một giao dịch; mỗi test in ra CU thực tế.
        mollusk.compute_budget.compute_unit_limit = 1_400_000;
        mollusk.sysvars.clock.unix_timestamp = START_TIME;

        // Vector 2.0 SDK chỉ dựng giao dịch khi fee payer là khoá thật (nằm trên curve Ed25519).
        let payer = std::iter::repeat_with(Address::new_unique).find(|a| a.is_on_curve()).unwrap();
        let mut accounts = HashMap::new();
        accounts.insert(payer, Account::new(100_000_000_000, 0, &system_program()));
        for program in [guard_program(), FALCON512, VECTOR] {
            accounts.insert(program, create_program_account_loader_v3(&program));
        }
        let (system, system_account) = keyed_account_for_system_program();
        accounts.insert(system, system_account);
        let (loader, loader_account) =
            create_keyed_account_for_builtin_program(&loader_keys::LOADER_V3, "solana_bpf_loader_upgradeable_program");
        accounts.insert(loader, loader_account);
        let (rent, rent_account) = mollusk.sysvars.keyed_account_for_rent_sysvar();
        accounts.insert(rent, rent_account);
        let (clock, clock_account) = mollusk.sysvars.keyed_account_for_clock_sysvar();
        accounts.insert(clock, clock_account);
        Self { mollusk, accounts, payer }
    }

    pub fn now(&self) -> i64 {
        self.mollusk.sysvars.clock.unix_timestamp
    }

    pub fn warp(&mut self, seconds: i64) {
        self.mollusk.sysvars.clock.unix_timestamp += seconds;
        self.mollusk.sysvars.clock.slot += 1;
        let (clock, clock_account) = self.mollusk.sysvars.keyed_account_for_clock_sysvar();
        self.accounts.insert(clock, clock_account);
    }

    /// Một giao dịch. Thành công thì ghi lại account; thất bại thì không đổi gì.
    pub fn send(&mut self, instructions: &[Instruction]) -> Sent {
        let instructions_sysvar: Address = "Sysvar1nstructions1111111111111111111111111".parse().unwrap();
        let mut list: Vec<(Address, Account)> = vec![(self.payer, self.accounts[&self.payer].clone())];
        for ix in instructions {
            for meta in &ix.accounts {
                if meta.pubkey == instructions_sysvar || list.iter().any(|(k, _)| *k == meta.pubkey) {
                    continue;
                }
                let account = self.accounts.get(&meta.pubkey).cloned().unwrap_or_default();
                list.push((meta.pubkey, account));
            }
        }
        let result = self.mollusk.process_transaction_instructions(instructions, &list, Some(&self.payer));
        let legacy_size = legacy_size(&self.payer, instructions);
        if result.program_result == TransactionProgramResult::Success {
            for (k, account) in &result.resulting_accounts {
                self.accounts.insert(*k, account.clone());
            }
        }
        Sent { result, legacy_size }
    }

    pub fn data(&self, at: &Address) -> &[u8] {
        &self.accounts.get(at).expect("account có trong Env").data
    }

    pub fn guard(&self, at: &Address) -> GuardView {
        let d = self.data(at);
        GuardView {
            mode: d[258],
            mode_epoch: u32::from_le_bytes(d[259..263].try_into().unwrap()),
            proposal_count: u64::from_le_bytes(d[263..271].try_into().unwrap()),
        }
    }

    pub fn proposal(&self, at: &Address) -> ProposalView {
        let d = self.data(at);
        ProposalView { by_guardian: d[80] == 1, approvals: d[101], status: d[102], fast_track: d[103] == 1 }
    }

    /// Tạo sẵn tài khoản Vector của guardian (như sau `Initialize`), nonce = NONCE.
    pub fn add_guardian_account(&mut self, g: &FalconGuardian) {
        let lamports = self.mollusk.sysvars.rent.minimum_balance(account_len(&g.identity));
        let account = build_vector_account(NONCE, &FALCON512, &g.identity, lamports, &g.identity);
        self.accounts.insert(g.address, account);
    }

    pub fn vector_nonce(&self, g: &FalconGuardian) -> [u8; 32] {
        self.data(&g.address)[..32].try_into().unwrap()
    }

    /// Các lệnh để guardian `g` chạy `inner` qua Vector, ký bằng khoá `signing_key`
    /// (thường là khoá của chính g; test chữ ký sai thì truyền khoá khác).
    pub fn falcon_instructions(
        &self,
        g: &FalconGuardian,
        signing_key: &falcon512::SecretKey,
        inner: &[Instruction],
    ) -> Vec<Instruction> {
        let nonce = self.vector_nonce(g);
        let sk = signing_key;
        let mut signers = [Vector::new(g.key.clone()).at(nonce, ()).sign_with(move |message: &[u8]| {
            Ok(falcon512::detached_sign(message, sk).as_bytes().to_vec())
        })];
        // Vector 2.0 bắt buộc có hạn: slot hiện tại + 300 (khoảng 2 phút), như mặc định của SDK.
        let options = Options { before: &[], after: &[], valid_until: self.mollusk.sysvars.clock.slot + DEFAULT_VALID_SLOTS };
        execute(&mut signers, &self.payer, inner, &options).expect("Vector SDK dựng được giao dịch").instructions
    }

    /// Guardian `g` ký bằng khoá của mình và gửi `inner` qua Vector.
    pub fn send_as_guardian(&mut self, g: &FalconGuardian, inner: &[Instruction]) -> Sent {
        let instructions = self.falcon_instructions(g, &g.sk, inner);
        self.send(&instructions)
    }
}

impl Default for Env {
    fn default() -> Self {
        Self::new()
    }
}

fn compact_len(n: usize) -> usize {
    match n {
        0..=0x7f => 1,
        0x80..=0x3fff => 2,
        _ => 3,
    }
}

/// Số chữ ký Ed25519 của giao dịch: fee payer cộng các account signer khác. Signer là PDA (Vector ký qua
/// CPI) vẫn nằm trong danh sách này ở lệnh bên trong, nên chỉ đếm account của các lệnh ngoài cùng.
pub fn signature_count(payer: &Address, instructions: &[Instruction]) -> usize {
    let mut signers = vec![*payer];
    for ix in instructions {
        for meta in &ix.accounts {
            if meta.is_signer && !signers.contains(&meta.pubkey) {
                signers.push(meta.pubkey);
            }
        }
    }
    signers.len()
}

/// Cỡ giao dịch legacy (không dùng address lookup table): chữ ký, header, danh sách địa chỉ,
/// blockhash, rồi từng lệnh.
pub fn legacy_size(payer: &Address, instructions: &[Instruction]) -> usize {
    let mut keys: Vec<(Address, bool)> = vec![(*payer, true)];
    for ix in instructions {
        for meta in &ix.accounts {
            match keys.iter_mut().find(|(k, _)| *k == meta.pubkey) {
                Some(entry) => entry.1 |= meta.is_signer,
                None => keys.push((meta.pubkey, meta.is_signer)),
            }
        }
        if !keys.iter().any(|(k, _)| *k == ix.program_id) {
            keys.push((ix.program_id, false));
        }
    }
    let signatures = keys.iter().filter(|(_, s)| *s).count();
    let mut size = compact_len(signatures) + 64 * signatures + 3 + compact_len(keys.len()) + 32 * keys.len() + 32;
    size += compact_len(instructions.len());
    for ix in instructions {
        size += 1 + compact_len(ix.accounts.len()) + ix.accounts.len() + compact_len(ix.data.len()) + ix.data.len();
    }
    size
}

/// Guard có các guardian Falcon cho trước. Operator là một khoá Ed25519 thường.
pub struct Fixture {
    pub env: Env,
    pub operator: Address,
    pub guardians: Vec<FalconGuardian>,
    pub guard: Address,
}

pub const OPERATOR_DELAY: i64 = 2 * DAY;
pub const GUARDIAN_DELAY: i64 = HOUR;

impl Fixture {
    pub fn new(guardian_count: usize, threshold: u8) -> Self {
        let mut env = Env::new();
        let creator = Address::new_unique();
        env.accounts.insert(creator, Account::new(10_000_000_000, 0, &system_program()));
        let operator = Address::new_unique();
        let guardians: Vec<FalconGuardian> = (0..guardian_count).map(|_| FalconGuardian::new()).collect();
        for g in &guardians {
            env.add_guardian_account(g);
        }
        let params = InitGuardParams {
            operator: key(&operator),
            guardians: guardians.iter().map(|g| key(&g.address)).collect(),
            guardian_threshold: threshold,
            operator_delay: OPERATOR_DELAY,
            guardian_delay: GUARDIAN_DELAY,
            fast_track_threshold: 0,
        };
        let sent = env.send(&[ix_init_guard(&creator, 0, &params)]);
        assert!(sent.ok(), "init_guard: {:?}", sent.result.program_result);
        let guard = guard_address(&creator, 0);
        Self { env, operator, guardians, guard }
    }

    pub fn next_proposal(&self) -> (u64, Address) {
        let index = self.env.guard(&self.guard).proposal_count;
        (index, proposal_address(&self.guard, index))
    }

    /// Operator (Ed25519) đề xuất.
    pub fn operator_propose(&mut self, action: Action) -> Address {
        let (index, proposal) = self.next_proposal();
        let payer = self.env.payer;
        let sent = self.env.send(&[ix_propose(&self.guard, index, &self.operator, &payer, &action)]);
        assert!(sent.ok(), "propose: {:?}", sent.result.program_result);
        proposal
    }
}

/// Dựng một program upgradeable mà quyền nâng cấp đang ở `authority`.
pub fn install_program(env: &mut Env, program: &Address, authority: &Address) {
    let loader = loader_keys::LOADER_V3;
    let programdata = Address::find_program_address(&[program.as_ref()], &loader).0;
    let mut data = 3u32.to_le_bytes().to_vec();
    data.extend_from_slice(&0u64.to_le_bytes());
    data.push(1);
    data.extend_from_slice(authority.as_ref());
    data.extend_from_slice(&[0; 64]); // ELF giả: SetAuthority không chạy code của program
    env.accounts.insert(programdata, Account { lamports: 1_000_000_000, data, owner: loader, executable: false, rent_epoch: 0 });
    let mut program_data = 2u32.to_le_bytes().to_vec();
    program_data.extend_from_slice(programdata.as_ref());
    env.accounts.insert(*program, Account { lamports: 1_000_000_000, data: program_data, owner: loader, executable: true, rent_epoch: 0 });
}

pub fn programdata_address(program: &Address) -> Address {
    Address::find_program_address(&[program.as_ref()], &loader_keys::LOADER_V3).0
}

pub fn programdata_authority(env: &Env, program: &Address) -> Option<Address> {
    let data = env.data(&programdata_address(program));
    (data[12] == 1).then(|| Address::new_from_array(data[13..45].try_into().unwrap()))
}

/// Account cho execute SetProgramAuthority.
pub fn set_program_authority_accounts(program: &Address, receiver: &Address) -> Vec<AccountMeta> {
    vec![
        AccountMeta::new_readonly(*program, false),
        AccountMeta::new(programdata_address(program), false),
        AccountMeta::new_readonly(*receiver, false),
        AccountMeta::new_readonly(loader_keys::LOADER_V3, false),
    ]
}
