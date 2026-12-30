//! Đợt 2: hành động thật qua CPI (spec mục 5.2, 5.3; AC5, AC6, AC7; T0.3, T0.5, T2.1–T2.4).
//!
//! Program "đích" được dựng thẳng trong LiteSVM bằng ELF của SPL Memo (code cũ) và SPL Token (code mới).
//! Gọi instruction "hello" kiểu memo: chạy được trước khi nâng cấp, lỗi sau khi nâng cấp, nên thấy rõ bytecode đã đổi.

use authority_guard_tests::*;
use solana_instruction::{AccountMeta, Instruction};

struct Target {
    program: Address,
    owner: Keypair,
    old_elf: Vec<u8>,
    new_elf: Vec<u8>,
}

/// Program đích do `owner` giữ upgrade authority, chưa nằm trong Guard.
fn target(f: &mut Fixture) -> Target {
    let old_elf = program_elf(&f.env, &addr_of(MEMO_PROGRAM));
    let new_elf = program_elf(&f.env, &addr_of(TOKEN_PROGRAM));
    assert_ne!(old_elf, new_elf);
    let owner = Keypair::new();
    f.env.fund(&owner.pubkey());
    let program = Keypair::new().pubkey();
    let max = old_elf.len().max(new_elf.len());
    install_upgradeable(&mut f.env, &program, &old_elf, Some(&owner.pubkey()), max);
    f.env.warp(1);
    Target { program, owner, old_elf, new_elf }
}

fn hello(program: &Address) -> Instruction {
    Instruction { program_id: *program, accounts: vec![], data: b"hello".to_vec() }
}

fn adopt(f: &mut Fixture, t: &Target) {
    let ix = ix_adopt_program(&f.guard, &t.program, &t.owner.pubkey(), true);
    let owner = t.owner.insecure_clone();
    f.env.send(&[ix], &[&owner]).expect("adopt_program");
}

// ---------- AC5, AC6 (T2.1, T0.3) ----------

#[test]
fn ac5_adopt_program_needs_current_authority_signature() {
    let mut f = Fixture::new(2, 1);
    let t = target(&mut f);

    // Authority thật nhưng không ký.
    let ix = ix_adopt_program(&f.guard, &t.program, &t.owner.pubkey(), false);
    expect_err(f.env.send(&[ix], &[]), err::ACCOUNT_NOT_SIGNER);

    // Người khác ký thay.
    let stranger = Keypair::new();
    let ix = ix_adopt_program(&f.guard, &t.program, &stranger.pubkey(), true);
    expect_err(f.env.send(&[ix], &[&stranger]), err::NOT_CURRENT_AUTHORITY);

    // Operator của Guard cũng không thay được authority thật.
    let op = f.operator.insecure_clone();
    let ix = ix_adopt_program(&f.guard, &t.program, &op.pubkey(), true);
    expect_err(f.env.send(&[ix], &[&op]), err::NOT_CURRENT_AUTHORITY);

    assert_eq!(programdata_authority(&f.env, &t.program), Some(t.owner.pubkey()));
}

#[test]
fn ac5_adopt_program_rejects_wrong_accounts() {
    let mut f = Fixture::new(2, 1);
    let t = target(&mut f);
    let owner = t.owner.insecure_clone();

    // Programdata không khớp program.
    let other = target(&mut f);
    let mut ix = ix_adopt_program(&f.guard, &t.program, &owner.pubkey(), true);
    ix.accounts[2] = AccountMeta::new(programdata_address(&other.program), false);
    expect_err(f.env.send(&[ix], &[&owner]), err::INVALID_TARGET_ACCOUNT);

    // Account không phải program upgradeable (memo thuộc loader khác hoặc không đúng layout).
    let not_upgradeable = Keypair::new().pubkey();
    let ix = ix_adopt_program(&f.guard, &not_upgradeable, &owner.pubkey(), true);
    expect_err(f.env.send(&[ix], &[&owner]), err::INVALID_TARGET_ACCOUNT);

    // Loader giả.
    let mut ix = ix_adopt_program(&f.guard, &t.program, &owner.pubkey(), true);
    ix.accounts[5] = AccountMeta::new_readonly(Keypair::new().pubkey(), false);
    expect_err(f.env.send(&[ix], &[&owner]), err::CONSTRAINT_ADDRESS);

    // Program đã bất biến thì không adopt được.
    let frozen = Keypair::new().pubkey();
    install_upgradeable(&mut f.env, &frozen, &t.old_elf, None, t.old_elf.len());
    let ix = ix_adopt_program(&f.guard, &frozen, &owner.pubkey(), true);
    expect_err(f.env.send(&[ix], &[&owner]), err::INVALID_TARGET_ACCOUNT);
}

#[test]
fn ac6_adopt_program_hands_authority_to_guard_pda() {
    let mut f = Fixture::new(2, 1);
    let t = target(&mut f);
    adopt(&mut f, &t);
    assert_eq!(programdata_authority(&f.env, &t.program), Some(f.authority()));

    // Khoá cũ hết quyền: tự gọi loader SetAuthority bằng khoá cũ thất bại.
    let data = 4u32.to_le_bytes().to_vec(); // UpgradeableLoaderInstruction::SetAuthority
    let direct = Instruction {
        program_id: loader(),
        accounts: vec![
            AccountMeta::new(programdata_address(&t.program), false),
            AccountMeta::new_readonly(t.owner.pubkey(), true),
            AccountMeta::new_readonly(t.owner.pubkey(), false),
        ],
        data,
    };
    let owner = t.owner.insecure_clone();
    assert!(f.env.send(&[direct], &[&owner]).is_err());
    assert_eq!(programdata_authority(&f.env, &t.program), Some(f.authority()));
}

// ---------- AC7 (T2.2) ----------

#[test]
fn ac7_upgrade_program_through_guard_replaces_bytecode() {
    let mut f = Fixture::new(2, 1);
    let t = target(&mut f);
    f.env.send(&[hello(&t.program)], &[]).expect("code cũ (memo) chạy được");
    adopt(&mut f, &t);

    let buffer = Keypair::new().pubkey();
    let authority = f.authority();
    write_buffer(&mut f.env, &buffer, Some(&authority), &t.new_elf);
    let spill = Keypair::new().pubkey();
    let action = Action::UpgradeProgram { program: key(&t.program), buffer: key(&buffer), spill: key(&spill) };
    let op = f.operator.insecure_clone();
    let p = f
        .propose_with(&op, action, vec![AccountMeta::new_readonly(buffer, false)])
        .expect("đề xuất nâng cấp");

    let accounts = upgrade_accounts(&t.program, &buffer, &spill);
    expect_err(f.execute_with(&p, accounts.clone(), &[]), err::TOO_EARLY);
    f.env.warp(OPERATOR_DELAY);
    f.execute_with(&p, accounts, &[]).expect("nâng cấp qua Guard");

    // Bytecode mới nằm trong programdata, buffer đã đóng, tiền thuê buffer về spill.
    let data = f.env.data(&programdata_address(&t.program));
    assert_eq!(&data[45..45 + t.new_elf.len()], t.new_elf.as_slice());
    assert!(f.env.svm.get_account(&buffer).map_or(true, |a| a.lamports == 0));
    assert!(f.env.svm.get_account(&spill).expect("spill nhận lamports").lamports > 0);
    assert_eq!(programdata_authority(&f.env, &t.program), Some(f.authority()));

    // Slot sau: code mới (SPL Token) không hiểu "hello" nữa.
    f.env.warp(1);
    assert!(f.env.send(&[hello(&t.program)], &[]).is_err(), "code mới phải khác code cũ");
}

#[test]
fn upgrade_buffer_must_be_frozen_when_proposed() {
    let mut f = Fixture::new(2, 1);
    let t = target(&mut f);
    adopt(&mut f, &t);
    let op = f.operator.insecure_clone();
    let spill = Keypair::new().pubkey();

    // Buffer còn do operator giữ: kẻ có khoá operator có thể đổi nội dung sau khi guardian đã kiểm tra.
    let open = Keypair::new().pubkey();
    write_buffer(&mut f.env, &open, Some(&op.pubkey()), &t.new_elf);
    let action = Action::UpgradeProgram { program: key(&t.program), buffer: key(&open), spill: key(&spill) };
    expect_err(
        f.propose_with(&op, action.clone(), vec![AccountMeta::new_readonly(open, false)]).map(|_| ()),
        err::BUFFER_NOT_FROZEN,
    );
    // Không truyền buffer.
    expect_err(f.propose_with(&op, action, vec![]).map(|_| ()), err::MISSING_ACCOUNT);
    // Account không phải buffer của loader.
    let fake = Keypair::new().pubkey();
    f.env.fund(&fake);
    let action = Action::UpgradeProgram { program: key(&t.program), buffer: key(&fake), spill: key(&spill) };
    expect_err(
        f.propose_with(&op, action, vec![AccountMeta::new_readonly(fake, false)]).map(|_| ()),
        err::INVALID_TARGET_ACCOUNT,
    );
    assert_eq!(f.env.guard(&f.guard).proposal_count, 0);
}

#[test]
fn upgrade_fails_when_guard_does_not_hold_the_program() {
    let mut f = Fixture::new(2, 1);
    let t = target(&mut f); // chưa adopt
    let buffer = Keypair::new().pubkey();
    let authority = f.authority();
    write_buffer(&mut f.env, &buffer, Some(&authority), &t.new_elf);
    let spill = Keypair::new().pubkey();
    let action = Action::UpgradeProgram { program: key(&t.program), buffer: key(&buffer), spill: key(&spill) };
    let op = f.operator.insecure_clone();
    let p = f.propose_with(&op, action, vec![AccountMeta::new_readonly(buffer, false)]).unwrap();
    f.env.warp(OPERATOR_DELAY);
    expect_err(f.execute_with(&p, upgrade_accounts(&t.program, &buffer, &spill), &[]), err::NOT_CURRENT_AUTHORITY);
    // Thiếu account khi execute.
    adopt(&mut f, &t);
    let mut partial = upgrade_accounts(&t.program, &buffer, &spill);
    partial.retain(|a| a.pubkey != loader());
    expect_err(f.execute_with(&p, partial, &[]), err::MISSING_ACCOUNT);
    // Đủ account thì chạy, và đề xuất chỉ chạy một lần.
    f.execute_with(&p, upgrade_accounts(&t.program, &buffer, &spill), &[]).unwrap();
    expect_err(f.execute_with(&p, upgrade_accounts(&t.program, &buffer, &spill), &[]), err::NOT_PENDING);
}

// ---------- T2.3 SetProgramAuthority ----------

#[test]
fn set_program_authority_moves_program_out_of_guard() {
    let mut f = Fixture::new(2, 1);
    let t = target(&mut f);
    adopt(&mut f, &t);

    // Người nhận không ký (ví dụ vault của chương trình khác): SetAuthority.
    let receiver = Keypair::new().pubkey();
    let p = f.operator_propose(Action::SetProgramAuthority { program: key(&t.program), new_authority: key(&receiver) });
    let accounts = vec![
        AccountMeta::new_readonly(t.program, false),
        AccountMeta::new(programdata_address(&t.program), false),
        AccountMeta::new_readonly(receiver, false),
        AccountMeta::new_readonly(loader(), false),
    ];
    expect_err(f.execute_with(&p, accounts.clone(), &[]), err::TOO_EARLY);
    f.env.warp(OPERATOR_DELAY);
    f.execute_with(&p, accounts, &[]).unwrap();
    assert_eq!(programdata_authority(&f.env, &t.program), Some(receiver));
}

#[test]
fn set_program_authority_checked_when_receiver_signs() {
    let mut f = Fixture::new(2, 1);
    let t = target(&mut f);
    adopt(&mut f, &t);
    let receiver = Keypair::new();
    let p = f.operator_propose(Action::SetProgramAuthority {
        program: key(&t.program),
        new_authority: key(&receiver.pubkey()),
    });
    f.env.warp(OPERATOR_DELAY);
    let accounts = vec![
        AccountMeta::new_readonly(t.program, false),
        AccountMeta::new(programdata_address(&t.program), false),
        AccountMeta::new_readonly(receiver.pubkey(), true),
        AccountMeta::new_readonly(loader(), false),
    ];
    f.execute_with(&p, accounts, &[&receiver]).unwrap();
    assert_eq!(programdata_authority(&f.env, &t.program), Some(receiver.pubkey()));
}

/// Kịch bản cứu hộ: khoá operator lộ, guardian lockdown rồi đủ threshold chuyển program sang chỗ an toàn.
#[test]
fn guardians_rescue_program_during_lockdown() {
    let mut f = Fixture::new(3, 2);
    let t = target(&mut f);
    adopt(&mut f, &t);

    // Kẻ tấn công có khoá operator đề xuất chuyển program cho mình.
    let attacker = Keypair::new().pubkey();
    let evil = f.operator_propose(Action::SetProgramAuthority { program: key(&t.program), new_authority: key(&attacker) });
    let g0 = f.guardian(0);
    let g1 = f.guardian(1);
    f.lockdown(&g0).unwrap();

    let safe = Keypair::new().pubkey();
    let rescue = f
        .propose(&g0, Action::SetProgramAuthority { program: key(&t.program), new_authority: key(&safe) })
        .unwrap();
    f.approve(&rescue, &g1).unwrap();
    f.env.warp(OPERATOR_DELAY);
    let accounts = |to: Address| {
        vec![
            AccountMeta::new_readonly(t.program, false),
            AccountMeta::new(programdata_address(&t.program), false),
            AccountMeta::new_readonly(to, false),
            AccountMeta::new_readonly(loader(), false),
        ]
    };
    expect_err(f.execute_with(&evil, accounts(attacker), &[]), err::STALE_PROPOSAL);
    f.execute_with(&rescue, accounts(safe), &[]).unwrap();
    assert_eq!(programdata_authority(&f.env, &t.program), Some(safe));
}

// ---------- T2.4 adopt_mint, SetTokenAuthority (T0.5) ----------

fn token() -> Address {
    addr_of(TOKEN_PROGRAM)
}
fn token_2022() -> Address {
    addr_of(TOKEN_2022_PROGRAM)
}

fn adopt_mint(f: &mut Fixture, mint: &Address, owner: &Keypair, program: &Address, kind: TokenAuthority) -> Result<(), solana_transaction_error::TransactionError> {
    let ix = ix_adopt_mint(&f.guard, mint, &owner.pubkey(), program, kind);
    f.env.send(&[ix], &[owner])
}

#[test]
fn adopt_mint_and_freeze_authority_spl_token() {
    let mut f = Fixture::new(2, 1);
    let owner = Keypair::new();
    let mint = Keypair::new().pubkey();
    create_mint(&mut f.env, &mint, &token(), Some(&owner.pubkey()), Some(&owner.pubkey()), None);

    let stranger = Keypair::new();
    expect_err(adopt_mint(&mut f, &mint, &stranger, &token(), TokenAuthority::MintTokens), err::NOT_CURRENT_AUTHORITY);
    adopt_mint(&mut f, &mint, &owner, &token(), TokenAuthority::MintTokens).unwrap();
    adopt_mint(&mut f, &mint, &owner, &token(), TokenAuthority::FreezeAccount).unwrap();
    assert_eq!(mint_authority(&f.env, &mint, TokenAuthority::MintTokens), Some(f.authority()));
    assert_eq!(mint_authority(&f.env, &mint, TokenAuthority::FreezeAccount), Some(f.authority()));

    // SPL Token không có permanent delegate.
    expect_err(
        adopt_mint(&mut f, &mint, &owner, &token(), TokenAuthority::PermanentDelegate),
        err::INVALID_TARGET_ACCOUNT,
    );
    // Token program giả, hoặc mint không thuộc token program được truyền.
    let fake = Keypair::new().pubkey();
    expect_err(adopt_mint(&mut f, &mint, &owner, &fake, TokenAuthority::MintTokens), err::INVALID_TARGET_ACCOUNT);
    expect_err(adopt_mint(&mut f, &mint, &owner, &token_2022(), TokenAuthority::MintTokens), err::INVALID_TARGET_ACCOUNT);
}

#[test]
fn t0_5_token_2022_permanent_delegate_can_move_into_guard() {
    let mut f = Fixture::new(2, 1);
    let owner = Keypair::new();
    let mint = Keypair::new().pubkey();
    create_mint(&mut f.env, &mint, &token_2022(), Some(&owner.pubkey()), None, Some(Some(&owner.pubkey())));
    adopt_mint(&mut f, &mint, &owner, &token_2022(), TokenAuthority::PermanentDelegate).unwrap();
    assert_eq!(mint_authority(&f.env, &mint, TokenAuthority::PermanentDelegate), Some(f.authority()));

    // Qua Guard: đổi permanent delegate sang khoá mới sau delay.
    let next = Keypair::new().pubkey();
    let p = f.operator_propose(Action::SetTokenAuthority {
        mint: key(&mint),
        authority_type: TokenAuthority::PermanentDelegate,
        new_authority: Some(key(&next)),
    });
    f.env.warp(OPERATOR_DELAY);
    let accounts = vec![AccountMeta::new(mint, false), AccountMeta::new_readonly(token_2022(), false)];
    f.execute_with(&p, accounts, &[]).unwrap();
    assert_eq!(mint_authority(&f.env, &mint, TokenAuthority::PermanentDelegate), Some(next));
}

#[test]
fn set_token_authority_through_guard() {
    let mut f = Fixture::new(2, 1);
    let owner = Keypair::new();
    let mint = Keypair::new().pubkey();
    create_mint(&mut f.env, &mint, &token_2022(), Some(&owner.pubkey()), Some(&owner.pubkey()), None);
    adopt_mint(&mut f, &mint, &owner, &token_2022(), TokenAuthority::MintTokens).unwrap();
    adopt_mint(&mut f, &mint, &owner, &token_2022(), TokenAuthority::FreezeAccount).unwrap();

    let new_minter = Keypair::new().pubkey();
    let to_new = f.operator_propose(Action::SetTokenAuthority {
        mint: key(&mint),
        authority_type: TokenAuthority::MintTokens,
        new_authority: Some(key(&new_minter)),
    });
    let revoke_freeze = f.operator_propose(Action::SetTokenAuthority {
        mint: key(&mint),
        authority_type: TokenAuthority::FreezeAccount,
        new_authority: None,
    });
    let accounts = vec![AccountMeta::new(mint, false), AccountMeta::new_readonly(token_2022(), false)];
    expect_err(f.execute_with(&to_new, accounts.clone(), &[]), err::TOO_EARLY);
    f.env.warp(OPERATOR_DELAY);
    // Thiếu token program.
    expect_err(f.execute_with(&to_new, vec![AccountMeta::new(mint, false)], &[]), err::MISSING_ACCOUNT);
    f.execute_with(&to_new, accounts.clone(), &[]).unwrap();
    f.execute_with(&revoke_freeze, accounts, &[]).unwrap();
    assert_eq!(mint_authority(&f.env, &mint, TokenAuthority::MintTokens), Some(new_minter));
    assert_eq!(mint_authority(&f.env, &mint, TokenAuthority::FreezeAccount), None);
}

// ---------- G5 (security-review.md): không nhận nhầm token account là mint ----------

#[test]
fn g5_token_account_is_not_taken_for_a_mint() {
    let mut f = Fixture::new(2, 1);
    let owner = Keypair::new();
    // Account của SPL Token dài 165 byte (cỡ token account) nhưng 82 byte đầu giống một mint hợp lệ.
    let fake = Keypair::new().pubkey();
    create_mint(&mut f.env, &fake, &token(), Some(&owner.pubkey()), None, None);
    let mut data = f.env.data(&fake);
    data.resize(165, 0);
    f.env.set_data(&fake, &token(), data);
    expect_err(adopt_mint(&mut f, &fake, &owner, &token(), TokenAuthority::MintTokens), err::INVALID_TARGET_ACCOUNT);

    // Token-2022: có phần extension nhưng byte loại account là Account (2), không phải Mint (1).
    let fake22 = Keypair::new().pubkey();
    create_mint(&mut f.env, &fake22, &token_2022(), Some(&owner.pubkey()), None, Some(Some(&owner.pubkey())));
    let mut data = f.env.data(&fake22);
    data[165] = 2;
    f.env.set_data(&fake22, &token_2022(), data);
    expect_err(adopt_mint(&mut f, &fake22, &owner, &token_2022(), TokenAuthority::MintTokens), err::INVALID_TARGET_ACCOUNT);

    // Mint thật của cả hai token program vẫn nhận bình thường.
    let real = Keypair::new().pubkey();
    create_mint(&mut f.env, &real, &token_2022(), Some(&owner.pubkey()), None, Some(Some(&owner.pubkey())));
    adopt_mint(&mut f, &real, &owner, &token_2022(), TokenAuthority::MintTokens).unwrap();
}

// ---------- AC16 (security-review.md G7): quyền trong extension Token-2022 ----------

/// Extension có authority dùng trong test: (quyền, loại extension, vị trí authority, kích thước dữ liệu).
const EXTENSIONS: [(TokenAuthority, u16, usize, usize); 4] = [
    (TokenAuthority::CloseMint, 3, 0, 32),
    (TokenAuthority::WithheldWithdraw, 1, 32, 108),
    (TokenAuthority::TransferHookProgramId, 14, 0, 64),
    (TokenAuthority::MetadataPointer, 18, 0, 64),
];

fn extension_data(owner: &Address, offset: usize, len: usize) -> Vec<u8> {
    let mut data = vec![0u8; len];
    data[offset..offset + 32].copy_from_slice(owner.as_ref());
    data
}

#[test]
fn ac16_token_2022_extension_authorities_move_into_guard_and_out_via_proposal() {
    let mut f = Fixture::new(2, 1);
    let owner = Keypair::new();
    let mint = Keypair::new().pubkey();
    let extensions: Vec<_> = EXTENSIONS.iter().map(|&(_, kind, offset, len)| (kind, extension_data(&owner.pubkey(), offset, len))).collect();
    create_mint_2022(&mut f.env, &mint, Some(&owner.pubkey()), &extensions);

    for &(authority, kind, offset, _) in &EXTENSIONS {
        let stranger = Keypair::new();
        expect_err(adopt_mint(&mut f, &mint, &stranger, &token_2022(), authority), err::NOT_CURRENT_AUTHORITY);
        adopt_mint(&mut f, &mint, &owner, &token_2022(), authority).unwrap_or_else(|e| panic!("{authority:?}: {e:?}"));
        assert_eq!(extension_authority(&f.env, &mint, kind, offset), Some(f.authority()), "{authority:?}");
    }

    // Qua Guard: chuyển quyền đóng mint sang khoá mới, bỏ hẳn quyền metadata pointer.
    let next = Keypair::new().pubkey();
    let close = f.operator_propose(Action::SetTokenAuthority {
        mint: key(&mint), authority_type: TokenAuthority::CloseMint, new_authority: Some(key(&next)),
    });
    let drop = f.operator_propose(Action::SetTokenAuthority {
        mint: key(&mint), authority_type: TokenAuthority::MetadataPointer, new_authority: None,
    });
    f.env.warp(OPERATOR_DELAY);
    let accounts = vec![AccountMeta::new(mint, false), AccountMeta::new_readonly(token_2022(), false)];
    f.execute_with(&close, accounts.clone(), &[]).unwrap();
    f.execute_with(&drop, accounts, &[]).unwrap();
    assert_eq!(extension_authority(&f.env, &mint, 3, 0), Some(next));
    assert_eq!(extension_authority(&f.env, &mint, 18, 0), None);
    // Quyền còn lại vẫn ở Guard.
    assert_eq!(extension_authority(&f.env, &mint, 14, 0), Some(f.authority()));
}

/// Metadata và group đổi quyền bằng lệnh riêng của chuẩn interface, permissioned burn bằng SetAuthority.
#[test]
fn ac16_metadata_group_and_permissioned_burn_move_in_and_out() {
    for (authority, kind) in [
        (TokenAuthority::PermissionedBurn, 28u16),
        (TokenAuthority::TokenMetadata, 19),
        (TokenAuthority::TokenGroup, 21),
    ] {
        for next in [Some(Keypair::new().pubkey()), None] {
            let mut f = Fixture::new(2, 1);
            let owner = Keypair::new();
            let mint = Keypair::new().pubkey();
            let mut value = owner.pubkey().to_bytes().to_vec();
            match kind {
                19 => {
                    value.extend_from_slice(mint.as_ref());
                    for text in ["Demo", "DEMO", "https://example.invalid/demo.json"] {
                        value.extend_from_slice(&(text.len() as u32).to_le_bytes());
                        value.extend_from_slice(text.as_bytes());
                    }
                    value.extend_from_slice(&0u32.to_le_bytes()); // additional_metadata
                }
                21 => {
                    value.extend_from_slice(mint.as_ref());
                    value.extend_from_slice(&0u64.to_le_bytes()); // size
                    value.extend_from_slice(&10u64.to_le_bytes()); // max_size
                }
                _ => {}
            }
            let rest = value[32..].to_vec();
            // Extension khác đứng trước, để bộ đọc phải đi qua TLV.
            create_mint_2022(&mut f.env, &mint, Some(&owner.pubkey()), &[(18, extension_data(&owner.pubkey(), 0, 64)), (kind, value)]);

            let stranger = Keypair::new();
            expect_err(adopt_mint(&mut f, &mint, &stranger, &token_2022(), authority), err::NOT_CURRENT_AUTHORITY);
            adopt_mint(&mut f, &mint, &owner, &token_2022(), authority).unwrap_or_else(|e| panic!("{authority:?}: {e:?}"));
            assert_eq!(extension_authority(&f.env, &mint, kind, 0), Some(f.authority()), "{authority:?}");
            assert_eq!(extension_authority(&f.env, &mint, 18, 0), Some(owner.pubkey()), "quyền khác không đổi");

            let p = f.operator_propose(Action::SetTokenAuthority {
                mint: key(&mint), authority_type: authority, new_authority: next.as_ref().map(key),
            });
            let accounts = vec![AccountMeta::new(mint, false), AccountMeta::new_readonly(token_2022(), false)];
            expect_err(f.execute_with(&p, accounts.clone(), &[]), err::TOO_EARLY);
            f.env.warp(OPERATOR_DELAY);
            f.execute_with(&p, accounts, &[]).unwrap_or_else(|e| panic!("{authority:?}: {e:?}"));
            assert_eq!(extension_authority(&f.env, &mint, kind, 0), next, "{authority:?}");
            assert!(f.env.data(&mint).ends_with(&rest), "nội dung còn lại giữ nguyên");
        }
    }
}

#[test]
fn ac16_missing_extension_or_spl_token_is_rejected() {
    let mut f = Fixture::new(2, 1);
    let owner = Keypair::new();
    // Mint Token-2022 không có extension MintCloseAuthority.
    let mint = Keypair::new().pubkey();
    create_mint_2022(&mut f.env, &mint, Some(&owner.pubkey()), &[(14, extension_data(&owner.pubkey(), 0, 64))]);
    for authority in [TokenAuthority::CloseMint, TokenAuthority::TokenMetadata, TokenAuthority::TokenGroup, TokenAuthority::PermissionedBurn] {
        expect_err(adopt_mint(&mut f, &mint, &owner, &token_2022(), authority), err::INVALID_TARGET_ACCOUNT);
    }
    // SPL Token không có extension.
    let spl = Keypair::new().pubkey();
    create_mint(&mut f.env, &spl, &token(), Some(&owner.pubkey()), None, None);
    expect_err(adopt_mint(&mut f, &spl, &owner, &token(), TokenAuthority::TransferHookProgramId), err::INVALID_TARGET_ACCOUNT);
}

#[test]
fn ac16_more_token_2022_extension_authorities() {
    let cases: [(TokenAuthority, u16, usize, usize); 8] = [
        (TokenAuthority::TransferFeeConfig, 1, 0, 108),
        (TokenAuthority::ConfidentialTransferMint, 4, 0, 65),
        (TokenAuthority::ConfidentialTransferFeeConfig, 16, 0, 129),
        (TokenAuthority::InterestRate, 10, 0, 52),
        (TokenAuthority::GroupPointer, 20, 0, 64),
        (TokenAuthority::GroupMemberPointer, 22, 0, 64),
        (TokenAuthority::ScaledUiAmount, 25, 0, 56),
        (TokenAuthority::Pause, 26, 0, 33),
    ];
    for (authority, kind, offset, len) in cases {
        let mut f = Fixture::new(2, 1);
        let owner = Keypair::new();
        let mint = Keypair::new().pubkey();
        create_mint_2022(&mut f.env, &mint, Some(&owner.pubkey()), &[(kind, extension_data(&owner.pubkey(), offset, len))]);
        adopt_mint(&mut f, &mint, &owner, &token_2022(), authority).unwrap_or_else(|e| panic!("{authority:?}: {e:?}"));
        assert_eq!(extension_authority(&f.env, &mint, kind, offset), Some(f.authority()), "{authority:?}");
    }
}
