//! Ngưỡng riêng cho đường nhanh (specs/authority-guard/fast-track-threshold.md, AC17–AC22).

use authority_guard_tests::*;
use solana_instruction::AccountMeta;

/// Đề xuất nâng cấp thật đang chờ, kèm account mà `execute` cần.
struct Patch {
    proposal: Address,
    program: Address,
    accounts: Vec<AccountMeta>,
    new_elf: Vec<u8>,
}

fn patch(f: &mut Fixture) -> Patch {
    let old_elf = program_elf(&f.env, &addr_of(MEMO_PROGRAM));
    let new_elf = program_elf(&f.env, &addr_of(TOKEN_PROGRAM));
    let program = Keypair::new().pubkey();
    let authority = f.authority();
    install_upgradeable(&mut f.env, &program, &old_elf, Some(&authority), old_elf.len().max(new_elf.len()));
    f.env.warp(1);
    let buffer = Keypair::new().pubkey();
    write_buffer(&mut f.env, &buffer, Some(&authority), &new_elf);
    let spill = Keypair::new().pubkey();
    let action = Action::UpgradeProgram { program: key(&program), buffer: key(&buffer), spill: key(&spill) };
    let op = f.operator.insecure_clone();
    let proposal = f
        .propose_with(&op, action, vec![AccountMeta::new_readonly(buffer, false)])
        .expect("đề xuất nâng cấp");
    Patch { proposal, program, accounts: upgrade_accounts(&program, &buffer, &spill), new_elf }
}

fn installed(f: &Fixture, p: &Patch) -> bool {
    f.env.data(&programdata_address(&p.program))[45..45 + p.new_elf.len()] == p.new_elf[..]
}

fn set_k(k: u8) -> Action {
    Action::UpdateConfig { change: ConfigChange { fast_track_threshold: Some(k), ..Default::default() } }
}

// ---------- AC17 ----------

#[test]
fn ac17_upgrade_runs_with_k_votes_when_one_guardian_is_away() {
    let mut f = Fixture::with_fast_track(3, 2, 2);
    let p = patch(&mut f);
    f.approve(&p.proposal, &f.guardian(0)).unwrap();
    expect_err(f.execute_with(&p.proposal, p.accounts.clone(), &[]), err::TOO_EARLY);
    assert!(!installed(&f, &p));

    // Guardian 1 vắng mặt, guardian 2 duyệt.
    f.approve(&p.proposal, &f.guardian(2)).unwrap();
    f.execute_with(&p.proposal, p.accounts.clone(), &[]).expect("đủ k phiếu");
    let view = f.env.proposal(&p.proposal);
    assert_eq!((view.status, view.fast_track), (STATUS_EXECUTED, true));
    assert!(view.executed_at < view.eta);
    assert!(installed(&f, &p));
    // Quyền vẫn ở trong Guard sau khi vá.
    assert_eq!(programdata_authority(&f.env, &p.program), Some(f.authority()));
}

#[test]
fn ac17_more_than_k_votes_also_runs() {
    let mut f = Fixture::with_fast_track(3, 2, 2);
    let p = patch(&mut f);
    f.approve_all(&p.proposal, 3);
    f.execute_with(&p.proposal, p.accounts.clone(), &[]).expect("thừa phiếu vẫn chạy");
    assert!(f.env.proposal(&p.proposal).fast_track);
}

#[test]
fn ac17_too_few_votes_still_runs_after_eta() {
    let mut f = Fixture::with_fast_track(3, 2, 2);
    let p = patch(&mut f);
    f.approve(&p.proposal, &f.guardian(0)).unwrap();
    f.env.warp(OPERATOR_DELAY);
    f.execute_with(&p.proposal, p.accounts.clone(), &[]).expect("hết time lock");
    assert!(!f.env.proposal(&p.proposal).fast_track);
}

// ---------- AC18 ----------

#[test]
fn ac18_other_actions_still_need_every_guardian() {
    let mut f = Fixture::with_fast_track(3, 2, 2);
    let authority = f.authority();
    let receiver = Keypair::new().pubkey();

    let program = Keypair::new().pubkey();
    let elf = program_elf(&f.env, &addr_of(MEMO_PROGRAM));
    install_upgradeable(&mut f.env, &program, &elf, Some(&authority), elf.len());
    let mint = Keypair::new().pubkey();
    let token = addr_of(TOKEN_PROGRAM);
    create_mint(&mut f.env, &mint, &token, Some(&authority), None, None);

    let cases = [
        (
            Action::SetProgramAuthority { program: key(&program), new_authority: key(&receiver) },
            vec![
                AccountMeta::new_readonly(program, false),
                AccountMeta::new(programdata_address(&program), false),
                AccountMeta::new_readonly(receiver, false),
                AccountMeta::new_readonly(loader(), false),
            ],
        ),
        (
            Action::SetTokenAuthority {
                mint: key(&mint),
                authority_type: TokenAuthority::MintTokens,
                new_authority: Some(key(&receiver)),
            },
            vec![AccountMeta::new(mint, false), AccountMeta::new_readonly(token, false)],
        ),
        // Đổi delay không tăng epoch, nên đặt cuối cũng không ảnh hưởng đề xuất khác.
        (
            Action::UpdateConfig { change: ConfigChange { operator_delay: Some(DAY), ..Default::default() } },
            vec![],
        ),
    ];
    for (action, accounts) in cases {
        let p = f.operator_propose(action);
        f.approve_all(&p, 2);
        expect_err(f.execute_with(&p, accounts.clone(), &[]), err::TOO_EARLY);
        f.approve(&p, &f.guardian(2)).unwrap();
        f.execute_with(&p, accounts, &[]).expect("đủ mọi guardian");
        assert!(f.env.proposal(&p).fast_track);
    }
    assert_eq!(programdata_authority(&f.env, &program), Some(receiver));
    assert_eq!(mint_authority(&f.env, &mint, TokenAuthority::MintTokens), Some(receiver));
}

// ---------- AC19 ----------

#[test]
fn ac19_zero_means_every_guardian_for_upgrades() {
    let mut f = Fixture::new(3, 2);
    let p = patch(&mut f);
    f.approve_all(&p.proposal, 2);
    expect_err(f.execute_with(&p.proposal, p.accounts.clone(), &[]), err::TOO_EARLY);
    f.approve(&p.proposal, &f.guardian(2)).unwrap();
    f.execute_with(&p.proposal, p.accounts.clone(), &[]).expect("đủ mọi guardian");

    let mut single = Fixture::new(1, 1);
    let p = patch(&mut single);
    single.approve_all(&p.proposal, 1);
    expect_err(single.execute_with(&p.proposal, p.accounts.clone(), &[]), err::TOO_EARLY);
}

// ---------- AC20 ----------

#[test]
fn ac20_init_guard_checks_k() {
    let mut env = Env::new();
    let creator = env.payer.insecure_clone();
    let operator = key(&Keypair::new().pubkey());
    let guardians: Vec<_> = (0..5).map(|_| key(&Keypair::new().pubkey())).collect();
    // (số guardian, threshold, k, hợp lệ)
    let cases = [
        (3, 1, 0, true),
        (3, 1, 1, false),
        (3, 1, 2, true),
        (3, 2, 2, true),
        (3, 3, 2, false),
        (3, 3, 3, true),
        (3, 1, 4, false),
        (5, 3, 2, false),
        (5, 3, 4, true),
        (1, 1, 0, true),
        (1, 1, 1, false),
        (1, 1, 2, false),
        (2, 1, 255, false),
    ];
    for (i, (n, threshold, k, ok)) in cases.into_iter().enumerate() {
        let params = InitGuardParams {
            operator,
            guardians: guardians[..n].to_vec(),
            guardian_threshold: threshold,
            operator_delay: OPERATOR_DELAY,
            guardian_delay: GUARDIAN_DELAY,
            fast_track_threshold: k,
        };
        let r = env.send(&[ix_init_guard(&creator.pubkey(), i as u64, &params)], &[]);
        if ok {
            r.unwrap_or_else(|e| panic!("n={n} threshold={threshold} k={k} phải hợp lệ: {e:?}"));
        } else {
            expect_err(r, err::INVALID_FAST_TRACK_THRESHOLD);
        }
    }
}

#[test]
fn ac20_update_config_keeps_k_consistent() {
    let mut f = Fixture::with_fast_track(4, 2, 3);
    let op = f.operator.insecure_clone();
    let two: Vec<_> = f.guardians[..2].iter().map(|g| key(&g.pubkey())).collect();
    let bad = [
        ConfigChange { fast_track_threshold: Some(1), ..Default::default() },
        ConfigChange { fast_track_threshold: Some(5), ..Default::default() },
        // k = 3 cũ thành sai khi chỉ còn 2 guardian, hoặc khi threshold lên 4.
        ConfigChange { guardians: Some(two.clone()), ..Default::default() },
        ConfigChange { guardian_threshold: Some(4), ..Default::default() },
    ];
    for change in bad {
        expect_err(
            f.propose(&op, Action::UpdateConfig { change }).map(|_| ()),
            err::INVALID_FAST_TRACK_THRESHOLD,
        );
    }
    let change = ConfigChange { guardians: Some(two), fast_track_threshold: Some(2), ..Default::default() };
    let p = f.operator_propose(Action::UpdateConfig { change });
    f.env.warp(OPERATOR_DELAY);
    f.execute(&p).expect("đổi k trong cùng đề xuất");
    let g = f.env.guard(&f.guard);
    assert_eq!((g.guardians.len(), g.fast_track_threshold), (2, 2));
}

// ---------- AC21 ----------

#[test]
fn ac21_lowering_k_waits_and_voids_old_proposals() {
    let mut f = Fixture::new(3, 2);
    let pending = patch(&mut f);
    f.approve_all(&pending.proposal, 2);

    let p = f.operator_propose(set_k(2));
    f.approve_all(&p, 2);
    expect_err(f.execute(&p), err::TOO_EARLY);
    assert_eq!(f.env.guard(&f.guard).fast_track_threshold, 0);

    f.approve(&p, &f.guardian(2)).unwrap();
    f.execute(&p).expect("mọi guardian đồng ý hạ k");
    let g = f.env.guard(&f.guard);
    assert_eq!((g.fast_track_threshold, g.mode_epoch), (2, 1));
    // Hai phiếu bỏ khi còn cần ba không được tính theo luật mới.
    expect_err(f.execute_with(&pending.proposal, pending.accounts.clone(), &[]), err::STALE_PROPOSAL);
    assert!(!installed(&f, &pending));
}

// ---------- AC22 ----------

#[test]
fn ac22_one_guardian_can_still_stop_a_patch_with_k_votes() {
    let mut f = Fixture::with_fast_track(3, 2, 2);
    let p = patch(&mut f);
    f.approve_all(&p.proposal, 2);
    f.cancel(&p.proposal, &f.guardian(2)).unwrap();
    expect_err(f.execute_with(&p.proposal, p.accounts.clone(), &[]), err::NOT_PENDING);

    let p = patch(&mut f);
    f.approve_all(&p.proposal, 2);
    f.lockdown(&f.guardian(2)).unwrap();
    expect_err(f.execute_with(&p.proposal, p.accounts.clone(), &[]), err::STALE_PROPOSAL);
    assert!(!installed(&f, &p));
}
