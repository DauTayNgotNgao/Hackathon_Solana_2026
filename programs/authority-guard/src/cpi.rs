//! CPI tới BPF Upgradeable Loader (v3), SPL Token và Token-2022, cùng bộ đọc account của chúng.
//!
//! Instruction được dựng tay (không kéo thêm crate) theo layout bincode/Pack chuẩn của từng program.
//! Mọi hàm đọc đều kiểm owner trước, theo `programs/authority-guard/CLAUDE.md`.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::{invoke, invoke_signed};
use anchor_lang::solana_program::sysvar;

use crate::actions::TokenAuthority;
use crate::errors::GuardError;
use crate::state::AUTHORITY_SEED;

pub const LOADER_V3: Pubkey = Pubkey::from_str_const("BPFLoaderUpgradeab1e11111111111111111111111");
pub const TOKEN_PROGRAM: Pubkey = Pubkey::from_str_const("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const TOKEN_2022_PROGRAM: Pubkey = Pubkey::from_str_const("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

// Tag của UpgradeableLoaderInstruction (u32 LE).
const LOADER_UPGRADE: u32 = 3;
const LOADER_SET_AUTHORITY: u32 = 4;
const LOADER_SET_AUTHORITY_CHECKED: u32 = 7;
// Tag của UpgradeableLoaderState (u32 LE).
const STATE_BUFFER: u32 = 1;
const STATE_PROGRAM: u32 = 2;
const STATE_PROGRAMDATA: u32 = 3;

const TOKEN_SET_AUTHORITY: u8 = 6;
const MINT_LEN: usize = 82;
const ACCOUNT_TYPE_OFFSET: usize = 165;
const ACCOUNT_TYPE_MINT: u8 = 1;
const EXTENSION_PERMANENT_DELEGATE: u16 = 12;
// 8 byte đầu của SHA-256("spl_token_metadata_interface:update_the_authority") và
// SHA-256("spl_token_group_interface:update_authority"). Token-2022 nhận hai lệnh này ngay trên account mint.
const UPDATE_METADATA_AUTHORITY: [u8; 8] = [215, 228, 166, 228, 84, 100, 86, 123];
const UPDATE_GROUP_AUTHORITY: [u8; 8] = [161, 105, 88, 1, 237, 221, 216, 203];

/// Account mà Guard cần để thực hiện một hành động: Authority PDA và các account client truyền thêm.
pub struct ExecAccounts<'a, 'info> {
    pub guard: Pubkey,
    pub authority: AccountInfo<'info>,
    pub authority_bump: u8,
    pub remaining: &'a [AccountInfo<'info>],
}

impl<'a, 'info> ExecAccounts<'a, 'info> {
    pub fn find(&self, key: &Pubkey) -> Result<AccountInfo<'info>> {
        self.remaining
            .iter()
            .find(|a| a.key == key)
            .cloned()
            .ok_or_else(|| error!(GuardError::MissingAccount))
    }

    fn signed<T>(&self, f: impl FnOnce(&[&[&[u8]]]) -> T) -> T {
        let bump = [self.authority_bump];
        let seeds: &[&[u8]] = &[AUTHORITY_SEED, self.guard.as_ref(), &bump];
        f(&[seeds])
    }
}

pub fn authority_address(guard: &Pubkey, bump: u8, program_id: &Pubkey) -> Result<Pubkey> {
    Pubkey::create_program_address(&[AUTHORITY_SEED, guard.as_ref(), &[bump]], program_id)
        .map_err(|_| error!(GuardError::InvalidTargetAccount))
}

pub fn programdata_address(program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[program.as_ref()], &LOADER_V3).0
}

fn tag(data: &[u8]) -> Option<u32> {
    Some(u32::from_le_bytes(data.get(..4)?.try_into().ok()?))
}

/// Nơi gọi phải kiểm độ dài trước.
fn key_at(data: &[u8], at: usize) -> Pubkey {
    let mut key = [0; 32];
    key.copy_from_slice(&data[at..at + 32]);
    Pubkey::new_from_array(key)
}

/// Option<Pubkey> kiểu bincode: 1 byte tag rồi 32 byte.
fn bincode_option(data: &[u8], at: usize) -> Result<Option<Pubkey>> {
    match data.get(at) {
        Some(0) => Ok(None),
        Some(1) if data.len() >= at + 33 => Ok(Some(key_at(data, at + 1))),
        _ => err!(GuardError::InvalidTargetAccount),
    }
}

/// COption<Pubkey> kiểu SPL: u32 tag rồi 32 byte.
fn coption(data: &[u8], at: usize) -> Result<Option<Pubkey>> {
    match tag(&data[at..]) {
        Some(0) => Ok(None),
        Some(1) => Ok(Some(key_at(data, at + 4))),
        _ => err!(GuardError::InvalidTargetAccount),
    }
}

fn require_loader_owned(info: &AccountInfo) -> Result<()> {
    require_keys_eq!(*info.owner, LOADER_V3, GuardError::InvalidTargetAccount);
    Ok(())
}

/// Program upgradeable: kiểm owner, tag, và trả về địa chỉ programdata ghi trong account.
pub fn read_program(info: &AccountInfo) -> Result<Pubkey> {
    require_loader_owned(info)?;
    let data = info.try_borrow_data()?;
    require!(data.len() >= 36 && tag(&data) == Some(STATE_PROGRAM), GuardError::InvalidTargetAccount);
    let programdata = key_at(&data, 4);
    require_keys_eq!(programdata, programdata_address(info.key), GuardError::InvalidTargetAccount);
    Ok(programdata)
}

/// ProgramData: tag u32, slot u64, rồi Option<Pubkey> ở byte 12.
pub fn read_programdata_authority(info: &AccountInfo) -> Result<Option<Pubkey>> {
    require_loader_owned(info)?;
    let data = info.try_borrow_data()?;
    require!(data.len() >= 45 && tag(&data) == Some(STATE_PROGRAMDATA), GuardError::InvalidTargetAccount);
    bincode_option(&data, 12)
}

/// Buffer: tag u32 rồi Option<Pubkey> ở byte 4.
pub fn read_buffer_authority(info: &AccountInfo) -> Result<Option<Pubkey>> {
    require_loader_owned(info)?;
    let data = info.try_borrow_data()?;
    require!(data.len() >= 37 && tag(&data) == Some(STATE_BUFFER), GuardError::InvalidTargetAccount);
    bincode_option(&data, 4)
}

fn require_token_program(token_program: &Pubkey) -> Result<()> {
    require!(
        *token_program == TOKEN_PROGRAM || *token_program == TOKEN_2022_PROGRAM,
        GuardError::InvalidTargetAccount
    );
    Ok(())
}

/// Lệnh đổi authority: `SetAuthority` với mã `AuthorityType`, hoặc lệnh riêng của chuẩn metadata/group.
enum SetBy {
    SetAuthority(u8),
    Interface([u8; 8]),
}

/// Cách đổi quyền, và với quyền nằm trong extension: loại extension cùng vị trí 32 byte authority trong phần
/// dữ liệu của extension (OptionalNonZeroPubkey: toàn số 0 là không có).
fn token_authority_spec(kind: TokenAuthority) -> (SetBy, Option<(u16, usize)>) {
    let (code, extension) = match kind {
        TokenAuthority::TokenMetadata => return (SetBy::Interface(UPDATE_METADATA_AUTHORITY), Some((19, 0))),
        TokenAuthority::TokenGroup => return (SetBy::Interface(UPDATE_GROUP_AUTHORITY), Some((21, 0))),
        TokenAuthority::PermissionedBurn => (17, Some((28, 0))),
        TokenAuthority::MintTokens => (0, None),
        TokenAuthority::FreezeAccount => (1, None),
        TokenAuthority::PermanentDelegate => (8, Some((EXTENSION_PERMANENT_DELEGATE, 0))),
        TokenAuthority::CloseMint => (6, Some((3, 0))),
        TokenAuthority::TransferFeeConfig => (4, Some((1, 0))),
        TokenAuthority::WithheldWithdraw => (5, Some((1, 32))),
        TokenAuthority::InterestRate => (7, Some((10, 0))),
        TokenAuthority::TransferHookProgramId => (10, Some((14, 0))),
        TokenAuthority::MetadataPointer => (12, Some((18, 0))),
        TokenAuthority::GroupPointer => (13, Some((20, 0))),
        TokenAuthority::GroupMemberPointer => (14, Some((22, 0))),
        TokenAuthority::ScaledUiAmount => (15, Some((25, 0))),
        TokenAuthority::Pause => (16, Some((26, 0))),
        TokenAuthority::ConfidentialTransferMint => (9, Some((4, 0))),
        TokenAuthority::ConfidentialTransferFeeConfig => (11, Some((16, 0))),
    };
    (SetBy::SetAuthority(code), extension)
}

/// Authority hiện tại của một mint. Kiểm owner là token program hợp lệ và mint đã khởi tạo.
pub fn read_mint_authority(mint: &AccountInfo, kind: TokenAuthority) -> Result<Option<Pubkey>> {
    require_token_program(mint.owner)?;
    let data = mint.try_borrow_data()?;
    // SPL Token: mint dài đúng 82 byte (token account dài 165). Token-2022: 82 byte, hoặc có extension
    // và byte loại account ở 165 là Mint. Không nhận nhầm token account là mint (security-review.md G5).
    let is_mint_layout = data.len() == MINT_LEN
        || (*mint.owner == TOKEN_2022_PROGRAM
            && data.len() > ACCOUNT_TYPE_OFFSET
            && data[ACCOUNT_TYPE_OFFSET] == ACCOUNT_TYPE_MINT);
    require!(is_mint_layout && data[45] == 1, GuardError::InvalidTargetAccount);
    match (kind, token_authority_spec(kind).1) {
        (TokenAuthority::MintTokens, _) => coption(&data, 0),
        (TokenAuthority::FreezeAccount, _) => coption(&data, 46),
        (_, Some((extension, offset))) => {
            require_keys_eq!(*mint.owner, TOKEN_2022_PROGRAM, GuardError::InvalidTargetAccount);
            extension_authority(&data, extension, offset)
        }
        (_, None) => err!(GuardError::InvalidTargetAccount),
    }
}

/// Authority nằm trong một extension của mint Token-2022: TLV sau byte loại account (165).
/// Mint không có extension đó thì báo lỗi: không có quyền để giữ.
fn extension_authority(data: &[u8], extension: u16, offset: usize) -> Result<Option<Pubkey>> {
    require!(
        data.len() > ACCOUNT_TYPE_OFFSET && data[ACCOUNT_TYPE_OFFSET] == ACCOUNT_TYPE_MINT,
        GuardError::InvalidTargetAccount
    );
    let mut at = ACCOUNT_TYPE_OFFSET + 1;
    while at + 4 <= data.len() {
        let kind = u16::from_le_bytes([data[at], data[at + 1]]);
        let len = u16::from_le_bytes([data[at + 2], data[at + 3]]) as usize;
        if kind == 0 {
            break;
        }
        let value = data.get(at + 4..at + 4 + len).ok_or(GuardError::InvalidTargetAccount)?;
        if kind == extension {
            require!(value.len() >= offset + 32, GuardError::InvalidTargetAccount);
            let key = key_at(value, offset);
            return Ok((key != Pubkey::default()).then_some(key));
        }
        at += 4 + len;
    }
    err!(GuardError::InvalidTargetAccount)
}

fn token_set_authority_ix(
    token_program: &Pubkey,
    mint: &Pubkey,
    current: &Pubkey,
    kind: TokenAuthority,
    new_authority: Option<Pubkey>,
) -> Instruction {
    let mut data;
    match token_authority_spec(kind).0 {
        SetBy::SetAuthority(code) => {
            data = vec![TOKEN_SET_AUTHORITY, code, new_authority.is_some() as u8];
            data.extend(new_authority.iter().flat_map(|key| key.to_bytes()));
        }
        // Chuẩn metadata/group: 32 byte số 0 nghĩa là bỏ quyền.
        SetBy::Interface(tag) => {
            data = tag.to_vec();
            data.extend_from_slice(new_authority.unwrap_or_default().as_ref());
        }
    }
    Instruction {
        program_id: *token_program,
        accounts: vec![AccountMeta::new(*mint, false), AccountMeta::new_readonly(*current, true)],
        data,
    }
}

fn loader_ix(tag: u32, accounts: Vec<AccountMeta>) -> Instruction {
    Instruction { program_id: LOADER_V3, accounts, data: tag.to_le_bytes().to_vec() }
}

// ---------------- adopt_* (người ký là authority hiện tại) ----------------

/// Chuyển upgrade authority vào Authority PDA bằng SetAuthorityChecked (PDA ký qua seeds).
pub fn adopt_program<'info>(
    exec: &ExecAccounts<'_, 'info>,
    program: &AccountInfo<'info>,
    programdata: &AccountInfo<'info>,
    current: &AccountInfo<'info>,
    loader: &AccountInfo<'info>,
) -> Result<()> {
    let expected = read_program(program)?;
    require_keys_eq!(expected, *programdata.key, GuardError::InvalidTargetAccount);
    let authority = read_programdata_authority(programdata)?.ok_or(GuardError::InvalidTargetAccount)?;
    require_keys_eq!(authority, *current.key, GuardError::NotCurrentAuthority);

    let ix = loader_ix(
        LOADER_SET_AUTHORITY_CHECKED,
        vec![
            AccountMeta::new(*programdata.key, false),
            AccountMeta::new_readonly(*current.key, true),
            AccountMeta::new_readonly(*exec.authority.key, true),
        ],
    );
    let infos = [programdata.clone(), current.clone(), exec.authority.clone(), loader.clone()];
    exec.signed(|seeds| invoke_signed(&ix, &infos, seeds))?;
    require!(
        read_programdata_authority(programdata)? == Some(*exec.authority.key),
        GuardError::AuthorityNotChanged
    );
    Ok(())
}

/// Chuyển một quyền của mint vào Authority PDA. Người nhận không cần ký với SetAuthority của SPL Token.
pub fn adopt_mint<'info>(
    exec: &ExecAccounts<'_, 'info>,
    mint: &AccountInfo<'info>,
    current: &AccountInfo<'info>,
    token_program: &AccountInfo<'info>,
    kind: TokenAuthority,
) -> Result<()> {
    require_token_program(token_program.key)?;
    require_keys_eq!(*mint.owner, *token_program.key, GuardError::InvalidTargetAccount);
    let authority = read_mint_authority(mint, kind)?;
    require!(authority == Some(*current.key), GuardError::NotCurrentAuthority);

    let ix = token_set_authority_ix(token_program.key, mint.key, current.key, kind, Some(*exec.authority.key));
    invoke(&ix, &[mint.clone(), current.clone(), token_program.clone()])?;
    require!(
        read_mint_authority(mint, kind)? == Some(*exec.authority.key),
        GuardError::AuthorityNotChanged
    );
    Ok(())
}

// ---------------- Hành động trong execute (Authority PDA ký) ----------------

fn program_and_data<'info>(exec: &ExecAccounts<'_, 'info>, program: &Pubkey) -> Result<(AccountInfo<'info>, AccountInfo<'info>)> {
    let program_info = exec.find(program)?;
    let programdata = exec.find(&read_program(&program_info)?)?;
    require!(
        read_programdata_authority(&programdata)? == Some(*exec.authority.key),
        GuardError::NotCurrentAuthority
    );
    Ok((program_info, programdata))
}

pub fn upgrade_program(exec: &ExecAccounts, program: &Pubkey, buffer: &Pubkey, spill: &Pubkey) -> Result<()> {
    let (program_info, programdata) = program_and_data(exec, program)?;
    let buffer_info = exec.find(buffer)?;
    require!(
        read_buffer_authority(&buffer_info)? == Some(*exec.authority.key),
        GuardError::BufferNotFrozen
    );
    let spill_info = exec.find(spill)?;
    let rent = exec.find(&sysvar::rent::ID)?;
    let clock = exec.find(&sysvar::clock::ID)?;
    let loader = exec.find(&LOADER_V3)?;

    let ix = loader_ix(
        LOADER_UPGRADE,
        vec![
            AccountMeta::new(*programdata.key, false),
            AccountMeta::new(*program, false),
            AccountMeta::new(*buffer, false),
            AccountMeta::new(*spill, false),
            AccountMeta::new_readonly(sysvar::rent::ID, false),
            AccountMeta::new_readonly(sysvar::clock::ID, false),
            AccountMeta::new_readonly(*exec.authority.key, true),
        ],
    );
    let infos = [
        programdata.clone(),
        program_info,
        buffer_info,
        spill_info,
        rent,
        clock,
        exec.authority.clone(),
        loader,
    ];
    exec.signed(|seeds| invoke_signed(&ix, &infos, seeds))?;
    // Upgrade không đổi authority. Đọc lại để chắc programdata vẫn do Guard giữ.
    require!(
        read_programdata_authority(&programdata)? == Some(*exec.authority.key),
        GuardError::AuthorityNotChanged
    );
    Ok(())
}

pub fn set_program_authority(exec: &ExecAccounts, program: &Pubkey, new_authority: &Pubkey) -> Result<()> {
    let (_, programdata) = program_and_data(exec, program)?;
    let new_info = exec.find(new_authority)?;
    let loader = exec.find(&LOADER_V3)?;
    let checked = new_info.is_signer;
    let ix = loader_ix(
        if checked { LOADER_SET_AUTHORITY_CHECKED } else { LOADER_SET_AUTHORITY },
        vec![
            AccountMeta::new(*programdata.key, false),
            AccountMeta::new_readonly(*exec.authority.key, true),
            AccountMeta::new_readonly(*new_authority, checked),
        ],
    );
    let infos = [programdata.clone(), exec.authority.clone(), new_info, loader];
    exec.signed(|seeds| invoke_signed(&ix, &infos, seeds))?;
    require!(
        read_programdata_authority(&programdata)? == Some(*new_authority),
        GuardError::AuthorityNotChanged
    );
    Ok(())
}

pub fn set_token_authority(
    exec: &ExecAccounts,
    mint: &Pubkey,
    kind: TokenAuthority,
    new_authority: Option<Pubkey>,
) -> Result<()> {
    let mint_info = exec.find(mint)?;
    let token_program = exec.find(mint_info.owner)?;
    require_token_program(token_program.key)?;
    require!(
        read_mint_authority(&mint_info, kind)? == Some(*exec.authority.key),
        GuardError::NotCurrentAuthority
    );
    let ix = token_set_authority_ix(token_program.key, mint, exec.authority.key, kind, new_authority);
    let infos = [mint_info.clone(), exec.authority.clone(), token_program];
    exec.signed(|seeds| invoke_signed(&ix, &infos, seeds))?;
    require!(read_mint_authority(&mint_info, kind)? == new_authority, GuardError::AuthorityNotChanged);
    Ok(())
}
