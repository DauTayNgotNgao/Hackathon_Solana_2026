//! Đợt 3: guardian là tài khoản Vector của khoá Falcon-512 (AC8, T3.2, T3.3).

use authority_guard_falcon_tests::*;

fn report(label: &str, sent: &Sent) {
    println!(
        "[đo] {label}: {} CU, giao dịch legacy {} byte (giới hạn {LEGACY_TX_LIMIT})",
        sent.result.compute_units_consumed, sent.legacy_size
    );
}

#[test]
fn ac8_falcon_guardian_locks_down_through_vector_passthrough() {
    let mut f = Fixture::new(2, 1);
    let before = f.env.guard(&f.guard);
    let nonce_before = f.env.vector_nonce(&f.guardians[0]);
    let lockdown = ix_lockdown(&f.guard, &f.guardians[0].address);

    let sent = f.env.send_as_guardian(&f.guardians[0], &[lockdown]);
    report("lockdown qua Vector Falcon", &sent);
    assert!(sent.ok(), "{:?}", sent.result.program_result);

    let after = f.env.guard(&f.guard);
    assert_eq!(after.mode, MODE_LOCKDOWN);
    assert_eq!(after.mode_epoch, before.mode_epoch + 1);
    assert_ne!(f.env.vector_nonce(&f.guardians[0]), nonce_before, "Advance phải đổi nonce");
    assert!(sent.legacy_size <= LEGACY_TX_LIMIT, "giao dịch {} byte, quá {LEGACY_TX_LIMIT}", sent.legacy_size);
}

#[test]
fn ac8_wrong_falcon_key_is_refused() {
    let mut f = Fixture::new(2, 1);
    let impostor = FalconGuardian::new();
    let lockdown = ix_lockdown(&f.guard, &f.guardians[0].address);
    // Đúng tài khoản Vector của guardian 0, nhưng ký bằng khoá Falcon khác.
    let instructions = f.env.falcon_instructions(&f.guardians[0], &impostor.sk, &[lockdown]);
    let sent = f.env.send(&instructions);
    assert!(!sent.ok());
    assert_eq!(f.env.guard(&f.guard).mode, MODE_NORMAL);
}

#[test]
fn ac8_signed_transaction_cannot_be_replayed() {
    let mut f = Fixture::new(2, 1);
    let lockdown = ix_lockdown(&f.guard, &f.guardians[0].address);
    let instructions = f.env.falcon_instructions(&f.guardians[0], &f.guardians[0].sk, &[lockdown]);
    assert!(f.env.send(&instructions).ok());
    // Nonce đã đổi nên chữ ký cũ không còn hợp lệ.
    f.env.warp(1);
    assert!(!f.env.send(&instructions).ok());
    assert_eq!(f.env.guard(&f.guard).mode_epoch, 1);
}

#[test]
fn ac8_falcon_account_of_another_guard_is_not_a_guardian() {
    let mut f = Fixture::new(2, 1);
    let outsider = FalconGuardian::new();
    f.env.add_guardian_account(&outsider);
    let lockdown = ix_lockdown(&f.guard, &outsider.address);
    let sent = f.env.send_as_guardian(&outsider, &[lockdown]);
    assert_eq!(sent.custom_error(), Some(err::NOT_GUARDIAN));
    assert_eq!(f.env.guard(&f.guard).mode, MODE_NORMAL);
}

#[test]
fn falcon_guardian_cancels_operator_proposal() {
    let mut f = Fixture::new(2, 1);
    let proposal = f.operator_propose(Action::Noop);
    let cancel = ix_cancel(&f.guard, &proposal, &f.guardians[1].address);
    let sent = f.env.send_as_guardian(&f.guardians[1], &[cancel]);
    report("cancel qua Vector Falcon", &sent);
    assert!(sent.ok(), "{:?}", sent.result.program_result);
    assert_eq!(f.env.proposal(&proposal).status, 2);
}

#[test]
fn ac13_fast_track_with_every_falcon_guardian() {
    let mut f = Fixture::new(2, 2);
    let proposal = f.operator_propose(Action::Noop);
    for i in 0..2 {
        let approve = ix_approve(&f.guard, &proposal, &f.guardians[i].address);
        let g = &f.guardians[i];
        let instructions = f.env.falcon_instructions(g, &g.sk, &[approve]);
        let sent = f.env.send(&instructions);
        report("approve qua Vector Falcon", &sent);
        assert!(sent.ok(), "{:?}", sent.result.program_result);
    }
    assert_eq!(f.env.proposal(&proposal).approvals, 0b11);
    // Chưa hết thời gian chờ của operator, nhưng mọi guardian Falcon đã ký: thực thi ngay.
    let sent = f.env.send(&[ix_execute(&f.guard, &proposal, vec![])]);
    assert!(sent.ok(), "{:?}", sent.result.program_result);
    let p = f.env.proposal(&proposal);
    assert_eq!(p.status, STATUS_EXECUTED);
    assert!(p.fast_track);
}

/// T3.3: kịch bản demo. Khoá Ed25519 của operator bị lộ; kẻ tấn công đề xuất lấy program. Guardian Falcon
/// lockdown, đề xuất của kẻ tấn công không chạy được, rồi hai guardian Falcon chuyển program về ví an toàn.
#[test]
fn t3_3_falcon_guardians_rescue_program_from_compromised_operator() {
    let mut f = Fixture::new(2, 2);
    let program = Address::new_unique();
    let authority = authority_address(&f.guard);
    install_program(&mut f.env, &program, &authority);

    // 1. Kẻ tấn công dùng khoá operator đã lộ.
    let attacker = Address::new_unique();
    let attack = f.operator_propose(Action::SetProgramAuthority { program: key(&program), new_authority: key(&attacker) });

    // 2. Watcher báo; một guardian Falcon lockdown.
    let lockdown = ix_lockdown(&f.guard, &f.guardians[0].address);
    let sent = f.env.send_as_guardian(&f.guardians[0], &[lockdown]);
    assert!(sent.ok(), "lockdown: {:?}", sent.result.program_result);

    // 3. Hết thời gian chờ, đề xuất của kẻ tấn công vẫn không chạy được.
    f.env.warp(OPERATOR_DELAY + 1);
    let sent = f.env.send(&[ix_execute(&f.guard, &attack, set_program_authority_accounts(&program, &attacker))]);
    assert_eq!(sent.custom_error(), Some(err::STALE_PROPOSAL));
    assert_eq!(programdata_authority(&f.env, &program), Some(authority));

    // 4. Guardian Falcon đề xuất chuyển program về ví an toàn (propose qua Vector: Vector → Guard → System).
    let safe = Address::new_unique();
    let (index, rescue) = f.next_proposal();
    let payer = f.env.payer;
    let propose = ix_propose(
        &f.guard,
        index,
        &f.guardians[0].address,
        &payer,
        &Action::SetProgramAuthority { program: key(&program), new_authority: key(&safe) },
    );
    let sent = f.env.send_as_guardian(&f.guardians[0], &[propose]);
    report("propose qua Vector Falcon", &sent);
    assert!(sent.ok(), "propose: {:?}", sent.result.program_result);
    assert!(f.env.proposal(&rescue).by_guardian);

    // 5. Người đề xuất đã tính là một phiếu; guardian 1 ký thêm thì đủ ngưỡng 2/2.
    assert_eq!(f.env.proposal(&rescue).approvals, 0b01);
    let again = ix_approve(&f.guard, &rescue, &f.guardians[0].address);
    assert_eq!(f.env.send_as_guardian(&f.guardians[0], &[again]).custom_error(), Some(err::ALREADY_APPROVED));
    let approve = ix_approve(&f.guard, &rescue, &f.guardians[1].address);
    assert!(f.env.send_as_guardian(&f.guardians[1], &[approve]).ok());
    assert_eq!(f.env.proposal(&rescue).approvals, 0b11);

    // 6. Chưa hết thời gian chờ của guardian thì chưa chạy; hết thì chạy, ai gửi cũng được.
    let execute = ix_execute(&f.guard, &rescue, set_program_authority_accounts(&program, &safe));
    assert_eq!(f.env.send(&[execute.clone()]).custom_error(), Some(err::TOO_EARLY));
    f.env.warp(GUARDIAN_DELAY);
    let sent = f.env.send(&[execute]);
    report("execute SetProgramAuthority", &sent);
    assert!(sent.ok(), "execute: {:?}", sent.result.program_result);
    assert_eq!(programdata_authority(&f.env, &program), Some(safe));
}
