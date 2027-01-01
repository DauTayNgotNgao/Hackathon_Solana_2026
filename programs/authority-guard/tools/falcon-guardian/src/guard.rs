//! Đọc account và dựng lệnh của Authority Guard. Bố cục theo docs/data-contract.md mục 3; test so với IDL.
use borsh::{BorshDeserialize, BorshSerialize};
use sha2::{Digest, Sha256};
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};

pub const GUARD_PROGRAM: &str = "AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf";
pub const SYSTEM_PROGRAM: &str = "11111111111111111111111111111111";
pub const LOADER_V3: &str = "BPFLoaderUpgradeab1e11111111111111111111111";
pub const TOKEN_PROGRAMS: [&str; 2] = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
pub const GUARD_SIZE: usize = 274;

pub type Key = [u8; 32];

pub fn guard_program() -> Address {
    GUARD_PROGRAM.parse().unwrap()
}

pub fn show(key: &Key) -> String {
    Address::new_from_array(*key).to_string()
}

fn sha8(text: &str) -> [u8; 8] {
    Sha256::digest(text.as_bytes())[..8].try_into().unwrap()
}

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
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

impl TokenAuthority {
    pub fn all() -> impl Iterator<Item = Self> {
        (0u8..).map_while(|i| borsh::from_slice(&[i]).ok())
    }

    /// Tên như trong IDL, không phân biệt hoa thường.
    pub fn parse(name: &str) -> Result<Self, String> {
        Self::all().find(|k| format!("{k:?}").eq_ignore_ascii_case(name)).ok_or_else(|| {
            format!("--authority phải là một trong: {}", Self::all().map(|k| format!("{k:?}")).collect::<Vec<_>>().join(", "))
        })
    }
}

#[derive(BorshSerialize, BorshDeserialize, Clone, PartialEq, Eq, Debug, Default)]
pub struct ConfigChange {
    pub operator: Option<Key>,
    pub guardians: Option<Vec<Key>>,
    pub guardian_threshold: Option<u8>,
    pub operator_delay: Option<i64>,
    pub guardian_delay: Option<i64>,
    pub fast_track_threshold: Option<u8>,
}

#[derive(BorshSerialize, BorshDeserialize, Clone, PartialEq, Eq, Debug)]
pub enum Action {
    Noop,
    UpgradeProgram { program: Key, buffer: Key, spill: Key },
    SetProgramAuthority { program: Key, new_authority: Key },
    SetTokenAuthority { mint: Key, authority_type: TokenAuthority, new_authority: Option<Key> },
    UpdateConfig { change: ConfigChange },
    Unlock { new_operator: Option<Key> },
}

impl Action {
    /// Nội dung bằng lời, để guardian đọc trước khi ký.
    pub fn describe(&self) -> Vec<String> {
        match self {
            Action::Noop => vec!["Không làm gì (Noop)".into()],
            Action::UpgradeProgram { program, buffer, spill } => vec![
                format!("Nâng cấp program {}", show(program)),
                format!("Code mới lấy từ buffer {}", show(buffer)),
                format!("Tiền thuê dư trả về {}", show(spill)),
            ],
            Action::SetProgramAuthority { program, new_authority } => vec![
                format!("Chuyển upgrade authority của program {}", show(program)),
                format!("Chủ mới: {}", show(new_authority)),
            ],
            Action::SetTokenAuthority { mint, authority_type, new_authority } => vec![
                format!("Chuyển quyền {authority_type:?} của mint {}", show(mint)),
                match new_authority {
                    Some(a) => format!("Chủ mới: {}", show(a)),
                    None => "Bỏ quyền này vĩnh viễn".into(),
                },
            ],
            Action::UpdateConfig { change } => {
                let mut out = vec!["Đổi cấu hình Guard".to_string()];
                if let Some(o) = &change.operator {
                    out.push(format!("Operator mới: {}", show(o)));
                }
                if let Some(list) = &change.guardians {
                    out.push(format!("Danh sách guardian mới: {}", list.iter().map(show).collect::<Vec<_>>().join(", ")));
                }
                if let Some(t) = change.guardian_threshold {
                    out.push(format!("Threshold mới: {t}"));
                }
                if let Some(d) = change.operator_delay {
                    out.push(format!("Thời gian chờ của operator: {d} giây"));
                }
                if let Some(d) = change.guardian_delay {
                    out.push(format!("Thời gian chờ của guardian: {d} giây"));
                }
                if let Some(k) = change.fast_track_threshold {
                    out.push(match k {
                        0 => "Vá khẩn cấp: cần phiếu của mọi guardian".into(),
                        k => format!("Vá khẩn cấp: chỉ cần {k} phiếu guardian là cài được code ngay"),
                    });
                }
                out
            }
            Action::Unlock { new_operator } => vec![
                "Thoát lockdown".into(),
                format!("Operator mới: {}", new_operator.as_ref().map_or("không có".into(), show)),
            ],
        }
    }

    /// Địa chỉ quan trọng nhất của hành động: người ký phải gõ lại 4 ký tự cuối. None thì dùng địa chỉ đề xuất.
    pub fn subject(&self) -> Option<Key> {
        match self {
            Action::UpgradeProgram { buffer, .. } => Some(*buffer),
            Action::SetProgramAuthority { new_authority, .. } => Some(*new_authority),
            Action::SetTokenAuthority { new_authority, .. } => *new_authority,
            Action::UpdateConfig { change } => change.operator,
            Action::Unlock { new_operator } => *new_operator,
            Action::Noop => None,
        }
    }
}

#[derive(BorshSerialize, BorshDeserialize, Clone, Debug)]
pub struct Guard {
    pub creator: Key,
    pub guard_id: u64,
    pub operator: Key,
    pub guardians: [Key; 5],
    pub guardian_count: u8,
    pub guardian_threshold: u8,
    pub operator_delay: i64,
    pub guardian_delay: i64,
    pub mode: u8,
    pub mode_epoch: u32,
    pub proposal_count: u64,
    pub authority_bump: u8,
    pub bump: u8,
    /// 0 = mọi guardian.
    pub fast_track_threshold: u8,
}

impl Guard {
    /// `owner` là program sở hữu account theo RPC.
    pub fn parse(owner: &str, data: &[u8]) -> Result<Self, String> {
        if owner != GUARD_PROGRAM || data.len() != GUARD_SIZE || data[..8] != sha8("account:Guard") {
            return Err("địa chỉ này không phải một Authority Guard".into());
        }
        let guard = Self::deserialize(&mut &data[8..]).map_err(|e| e.to_string())?;
        if guard.guardian_count as usize > guard.guardians.len() {
            return Err("account Guard hỏng".into());
        }
        Ok(guard)
    }

    pub fn locked(&self) -> bool {
        self.mode == 1
    }

    pub fn active(&self) -> &[Key] {
        &self.guardians[..self.guardian_count as usize]
    }

    /// Số phiếu để đề xuất của operator chạy ngay (`Guard::fast_track_votes` trong program). None: phải chờ.
    pub fn fast_track_votes(&self, action: &Action) -> Option<u8> {
        if self.guardian_count < 2 {
            return None;
        }
        match action {
            Action::UpgradeProgram { .. } if self.fast_track_threshold != 0 => Some(self.fast_track_threshold),
            _ => Some(self.guardian_count),
        }
    }

    pub fn index_of(&self, who: &Address) -> Option<usize> {
        self.active().iter().position(|g| *g == who.to_bytes())
    }
}

#[derive(BorshSerialize, BorshDeserialize, Clone, Debug)]
pub struct Proposal {
    pub guard: Key,
    pub index: u64,
    pub proposer: Key,
    pub by_guardian: bool,
    pub mode_epoch: u32,
    pub created_at: i64,
    pub eta: i64,
    pub approvals: u8,
    pub status: u8,
    pub fast_track: bool,
    pub executed_at: i64,
    pub bump: u8,
    pub action: Action,
}

impl Proposal {
    /// Account dài hơn nội dung (cấp đủ cho Action lớn nhất), nên chỉ đọc phần đầu.
    pub fn parse(owner: &str, data: &[u8], guard: &Address, index: u64) -> Result<Self, String> {
        if owner != GUARD_PROGRAM || data.len() < 8 || data[..8] != sha8("account:Proposal") {
            return Err(format!("không có đề xuất #{index}"));
        }
        let p = Self::deserialize(&mut &data[8..]).map_err(|e| e.to_string())?;
        if p.guard != guard.to_bytes() || p.index != index {
            return Err("đề xuất không thuộc Guard này".into());
        }
        Ok(p)
    }

    pub fn live(&self, guard: &Guard) -> bool {
        self.status == 0 && self.mode_epoch == guard.mode_epoch
    }
}

pub fn proposal_address(guard: &Address, index: u64) -> Address {
    Address::find_program_address(&[b"proposal", guard.as_ref(), &index.to_le_bytes()], &guard_program()).0
}

/// Authority PDA: địa chỉ giữ quyền thay cho Guard.
pub fn authority_address(guard: &Address) -> Address {
    Address::find_program_address(&[b"authority", guard.as_ref()], &guard_program()).0
}

pub fn programdata_address(program: &Address) -> Address {
    Address::find_program_address(&[program.as_ref()], &LOADER_V3.parse().unwrap()).0
}

/// Ai cũng gửi được. `token_program` là owner của mint, chỉ cần cho SetTokenAuthority.
pub fn execute(guard: &Address, index: u64, action: &Action, token_program: Option<Address>) -> Result<Instruction, String> {
    let known = |a: &str| AccountMeta::new_readonly(a.parse().unwrap(), false);
    let at = |k: &Key| Address::new_from_array(*k);
    let mut accounts = vec![
        AccountMeta::new(*guard, false),
        AccountMeta::new(proposal_address(guard, index), false),
        AccountMeta::new_readonly(authority_address(guard), false),
    ];
    match action {
        Action::Noop | Action::UpdateConfig { .. } | Action::Unlock { .. } => {}
        Action::UpgradeProgram { program, buffer, spill } => accounts.extend([
            AccountMeta::new(programdata_address(&at(program)), false),
            AccountMeta::new(at(program), false),
            AccountMeta::new(at(buffer), false),
            AccountMeta::new(at(spill), false),
            known("SysvarRent111111111111111111111111111111111"),
            known("SysvarC1ock11111111111111111111111111111111"),
            known(LOADER_V3),
        ]),
        Action::SetProgramAuthority { program, new_authority } => accounts.extend([
            AccountMeta::new(programdata_address(&at(program)), false),
            AccountMeta::new_readonly(at(program), false),
            AccountMeta::new_readonly(at(new_authority), false),
            known(LOADER_V3),
        ]),
        Action::SetTokenAuthority { mint, .. } => accounts.extend([
            AccountMeta::new(at(mint), false),
            AccountMeta::new_readonly(token_program.ok_or("không đọc được mint")?, false),
        ]),
    }
    Ok(ix("execute", &[], accounts))
}

fn ix(name: &str, args: &[u8], accounts: Vec<AccountMeta>) -> Instruction {
    let mut data = sha8(&format!("global:{name}")).to_vec();
    data.extend_from_slice(args);
    Instruction { program_id: guard_program(), accounts, data }
}

pub fn lockdown(guard: &Address, guardian: &Address) -> Instruction {
    ix("lockdown", &[], vec![AccountMeta::new(*guard, false), AccountMeta::new_readonly(*guardian, true)])
}

/// Guardian Vector không trả rent được, nên `payer` là ví trả phí.
pub fn propose(guard: &Address, index: u64, guardian: &Address, payer: &Address, action: &Action) -> Instruction {
    ix(
        "propose",
        &borsh::to_vec(action).unwrap(),
        vec![
            AccountMeta::new(*guard, false),
            AccountMeta::new(proposal_address(guard, index), false),
            AccountMeta::new_readonly(*guardian, true),
            AccountMeta::new(*payer, true),
            AccountMeta::new_readonly(SYSTEM_PROGRAM.parse().unwrap(), false),
        ],
    )
}

/// `name` là "approve" hoặc "cancel": hai lệnh có cùng danh sách account.
pub fn vote(name: &str, guard: &Address, index: u64, guardian: &Address) -> Instruction {
    ix(
        name,
        &[],
        vec![
            AccountMeta::new_readonly(*guard, false),
            AccountMeta::new(proposal_address(guard, index), false),
            AccountMeta::new_readonly(*guardian, true),
        ],
    )
}

pub fn error_text(code: u64) -> String {
    match code {
        6001 => "khoá này không phải guardian của Guard".into(),
        6002 => "guardian chỉ huỷ được đề xuất của operator hoặc của chính mình".into(),
        6003 => "Guard đang lockdown".into(),
        6004 => "Guard chưa lockdown".into(),
        6005 => "đề xuất không còn chờ".into(),
        6006 => "đề xuất đã hết hiệu lực (Guard đổi chế độ)".into(),
        6007 => "chưa hết thời gian chờ".into(),
        6008 => "chưa đủ phiếu guardian".into(),
        6009 => "guardian này đã duyệt rồi".into(),
        6018 => "Guard không giữ quyền này".into(),
        6023 => "operator mới phải khác operator hiện tại".into(),
        _ => format!("mã lỗi {code}"),
    }
}
