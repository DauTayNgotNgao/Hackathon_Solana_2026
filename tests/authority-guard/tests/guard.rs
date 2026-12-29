//! Tiêu chí chấp nhận Đợt 1 của Authority Guard (specs/authority-guard/spec.md mục 6).
//! AC5–AC8 thuộc Đợt 2 và Đợt 3.

use authority_guard_tests::*;

fn noop() -> Action {
    Action::Noop
}

// ---------- Giới hạn tham số (spec 5.4) ----------

#[test]
fn init_guard_stores_config_and_layout() {
    let f = Fixture::new(3, 2);
    let g = f.env.guard(&f.guard);
    assert_eq!(g.creator, f.env.payer.pubkey());
    assert_eq!(g.guard_id, 1);
    assert_eq!(g.operator, f.operator.pubkey());
    assert_eq!(g.guardians, f.guardians.iter().map(|k| k.pubkey()).collect::<Vec<_>>());
    assert_eq!(g.guardian_threshold, 2);
    assert_eq!((g.operator_delay, g.guardian_delay), (OPERATOR_DELAY, GUARDIAN_DELAY));
    assert_eq!((g.mode, g.mode_epoch, g.proposal_count), (MODE_NORMAL, 0, 0));
    assert_eq!(g.fast_track_threshold, 0);
    let custom = Fixture::with_fast_track(3, 2, 2);
    assert_eq!(custom.env.guard(&custom.guard).fast_track_threshold, 2);
    // bump lưu trong account phải khớp PDA tính lại.
    let creator = f.env.payer.pubkey();
    let (_, guard_bump) = solana_address::Address::find_program_address(
        &[b"guard", creator.as_ref(), &1u64.to_le_bytes()],
        &program_id(),
    );
    let (_, authority_bump) = solana_address::Address::find_program_address(
        &[b"authority", f.guard.as_ref()],
        &program_id(),
    );
    assert_eq!((g.bump, g.authority_bump), (guard_bump, authority_bump));
    // Ô guardian trống là toàn số 0.
    let data = f.env.data(&f.guard);
    assert!(data[guard_offset::GUARDIANS + 32 * 3..guard_offset::GUARDIAN_COUNT].iter().all(|b| *b == 0));
}

#[test]
fn init_guard_rejects_bad_params() {
    let mut env = Env::new();
    let creator = env.payer.insecure_clone();
    let operator = Keypair::new().pubkey();
    let gs: Vec<_> = (0..6).map(|_| Keypair::new().pubkey()).collect();
    let base = InitGuardParams {
        operator: key(&operator),
        guardians: gs[..2].iter().map(key).collect(),
        guardian_threshold: 1,
        operator_delay: 48 * HOUR,
        guardian_delay: DAY,
        fast_track_threshold: 0,
    };
    let cases: Vec<(InitGuardParams, u32)> = vec![
        (InitGuardParams { operator: [0; 32], ..base.clone() }, err::INVALID_OPERATOR),
        (InitGuardParams { guardians: vec![], ..base.clone() }, err::INVALID_GUARDIANS),
        (InitGuardParams { guardians: gs.iter().map(key).collect(), ..base.clone() }, err::INVALID_GUARDIANS),
        (InitGuardParams { guardians: vec![key(&gs[0]), key(&gs[0])], ..base.clone() }, err::INVALID_GUARDIANS),
        (InitGuardParams { guardians: vec![key(&gs[0]), key(&operator)], ..base.clone() }, err::INVALID_GUARDIANS),
        (InitGuardParams { guardians: vec![key(&gs[0]), [0; 32]], ..base.clone() }, err::INVALID_GUARDIANS),
        (InitGuardParams { guardian_threshold: 0, ..base.clone() }, err::INVALID_THRESHOLD),
        (InitGuardParams { guardian_threshold: 3, ..base.clone() }, err::INVALID_THRESHOLD),
        (InitGuardParams { operator_delay: DAY - 1, ..base.clone() }, err::INVALID_OPERATOR_DELAY),
        (InitGuardParams { operator_delay: 60, ..base.clone() }, err::INVALID_OPERATOR_DELAY),
        (InitGuardParams { operator_delay: 30 * DAY + 1, ..base.clone() }, err::INVALID_OPERATOR_DELAY),
        (InitGuardParams { guardian_delay: -1, ..base.clone() }, err::INVALID_GUARDIAN_DELAY),
        (InitGuardParams { guardian_delay: 7 * DAY + 1, ..base.clone() }, err::INVALID_GUARDIAN_DELAY),
    ];
    for (i, (params, code)) in cases.into_iter().enumerate() {
        let r = env.send(&[ix_init_guard(&creator.pubkey(), 100 + i as u64, &params)], &[]);
        expect_err(r, code);
    }
    // Biên hợp lệ: 5 guardian, delay tối thiểu và tối đa.
    for (i, (op_delay, g_delay)) in [(DAY, 0), (30 * DAY, 7 * DAY)].into_iter().enumerate() {
        let ok = InitGuardParams {
            guardians: gs[..5].iter().map(key).collect(),
            guardian_threshold: 5,
            operator_delay: op_delay,
            guardian_delay: g_delay,
            ..base.clone()
        };
        env.send(&[ix_init_guard(&creator.pubkey(), 200 + i as u64, &ok)], &[])
            .expect("tham số biên hợp lệ");
    }
}

// ---------- AC1 ----------

#[test]
fn ac1_operator_cannot_execute_before_eta() {
    let mut f = Fixture::new(2, 1);
    let p = f.operator_propose(noop());
    let view = f.env.proposal(&p);
    assert_eq!(view.eta, view.created_at + OPERATOR_DELAY);
    assert_eq!((view.by_guardian, view.status, view.approvals), (false, STATUS_PENDING, 0));

    expect_err(f.execute(&p), err::TOO_EARLY);
    f.env.warp(OPERATOR_DELAY - 1);
    expect_err(f.execute(&p), err::TOO_EARLY);
    f.env.warp(1);
    f.execute(&p).expect("execute đúng eta");

    let view = f.env.proposal(&p);
    assert_eq!((view.status, view.fast_track), (STATUS_EXECUTED, false));
    assert_eq!(view.executed_at, f.env.now());
}

// ---------- AC2 ----------

#[test]
fn ac2_guardian_cancel_blocks_execute() {
    let mut f = Fixture::new(2, 1);
    let p = f.operator_propose(noop());
    let g = f.guardian(1);
    f.cancel(&p, &g).expect("guardian huỷ");
    assert_eq!(f.env.proposal(&p).status, STATUS_CANCELLED);
    f.env.warp(OPERATOR_DELAY);
    expect_err(f.execute(&p), err::NOT_PENDING);
    expect_err(f.cancel(&p, &g), err::NOT_PENDING);
}

#[test]
fn operator_cancels_only_own_proposal_in_normal() {
    let mut f = Fixture::new(2, 1);
    let p = f.operator_propose(noop());
    let op = f.operator.insecure_clone();
    f.cancel(&p, &op).expect("operator huỷ đề xuất của mình");
    assert_eq!(f.env.proposal(&p).status, STATUS_CANCELLED);
}

// ---------- AC3 ----------

#[test]
fn ac3_lockdown_blocks_every_operator_action() {
    let mut f = Fixture::new(2, 1);
    let p = f.operator_propose(noop());
    // Đủ phiếu đường nhanh trước khi lockdown cũng không cứu được đề xuất.
    f.approve_all(&p, 2);

    let g = f.guardian(0);
    f.lockdown(&g).expect("một guardian bật lockdown");
    let guard = f.env.guard(&f.guard);
    assert_eq!((guard.mode, guard.mode_epoch), (MODE_LOCKDOWN, 1));

    let op = f.operator.insecure_clone();
    expect_err(f.propose(&op, noop()).map(|_| ()), err::NOT_GUARDIAN);
    expect_err(f.cancel(&p, &op), err::NOT_ALLOWED_TO_CANCEL);
    expect_err(f.approve(&p, &op), err::NOT_GUARDIAN);
    expect_err(f.lockdown(&op), err::NOT_GUARDIAN);
    expect_err(f.execute(&p), err::STALE_PROPOSAL);
    f.env.warp(OPERATOR_DELAY + DAY);
    expect_err(f.execute(&p), err::STALE_PROPOSAL);
    // Bật lockdown lần hai không được.
    expect_err(f.lockdown(&g), err::GUARD_LOCKED);
}

// ---------- AC4 ----------

#[test]
fn ac4_lockdown_proposal_needs_threshold() {
    let mut f = Fixture::new(3, 2);
    let g0 = f.guardian(0);
    let g1 = f.guardian(1);
    f.lockdown(&g0).unwrap();

    let new_op = Keypair::new();
    let p = f.propose(&g0, Action::Unlock { new_operator: Some(key(&new_op.pubkey())) }).expect("guardian đề xuất");
    let view = f.env.proposal(&p);
    assert_eq!((view.by_guardian, view.approvals), (true, 0b001));
    assert_eq!(view.eta, view.created_at + GUARDIAN_DELAY);

    f.env.warp(GUARDIAN_DELAY);
    expect_err(f.execute(&p), err::NOT_ENOUGH_APPROVALS);
    f.approve(&p, &g1).unwrap();
    assert_eq!(f.env.proposal(&p).approvals, 0b011);
    f.execute(&p).expect("đủ threshold");

    let guard = f.env.guard(&f.guard);
    assert_eq!((guard.mode, guard.mode_epoch), (MODE_NORMAL, 2));
    // Về Normal thì operator mới đề xuất được.
    f.propose(&new_op, noop()).expect("operator mới");
}

#[test]
fn ac4_guardian_proposal_waits_guardian_delay() {
    let mut f = Fixture::new(2, 1);
    let g0 = f.guardian(0);
    f.lockdown(&g0).unwrap();
    let new_op = Keypair::new();
    let p = f.propose(&g0, Action::Unlock { new_operator: Some(key(&new_op.pubkey())) }).unwrap();
    expect_err(f.execute(&p), err::TOO_EARLY);
    f.env.warp(GUARDIAN_DELAY);
    f.execute(&p).unwrap();
    let guard = f.env.guard(&f.guard);
    assert_eq!((guard.mode, guard.operator), (MODE_NORMAL, new_op.pubkey()));
    // Operator cũ hết quyền, operator mới đề xuất được.
    let old = f.operator.insecure_clone();
    expect_err(f.propose(&old, noop()).map(|_| ()), err::NOT_OPERATOR);
    f.propose(&new_op, noop()).expect("operator mới");
}

#[test]
fn unlock_is_only_for_guardians_in_lockdown() {
    let mut f = Fixture::new(2, 1);
    let op = f.operator.insecure_clone();
    expect_err(f.propose(&op, Action::Unlock { new_operator: None }).map(|_| ()), err::ACTION_NOT_ALLOWED);
    // Unlock với operator mới trùng guardian bị từ chối.
    let g0 = f.guardian(0);
    f.lockdown(&g0).unwrap();
    let bad = Action::Unlock { new_operator: Some(key(&f.guardians[1].pubkey())) };
    expect_err(f.propose(&g0, bad).map(|_| ()), err::INVALID_GUARDIANS);
}

// ---------- AC9 ----------

#[test]
fn ac9_outsider_cannot_propose_cancel_or_lockdown() {
    let mut f = Fixture::new(2, 1);
    let outsider = Keypair::new();
    f.env.fund(&outsider.pubkey());
    let p = f.operator_propose(noop());

    expect_err(f.propose(&outsider, noop()).map(|_| ()), err::NOT_OPERATOR);
    expect_err(f.cancel(&p, &outsider), err::NOT_ALLOWED_TO_CANCEL);
    expect_err(f.lockdown(&outsider), err::NOT_GUARDIAN);
    expect_err(f.approve(&p, &outsider), err::NOT_GUARDIAN);

    // Guardian cũng không đề xuất được khi đang Normal.
    let g0 = f.guardian(0);
    expect_err(f.propose(&g0, noop()).map(|_| ()), err::NOT_OPERATOR);

    // Ở Lockdown, người ngoài và operator đều không đề xuất được.
    f.lockdown(&g0).unwrap();
    expect_err(f.propose(&outsider, noop()).map(|_| ()), err::NOT_GUARDIAN);
    assert_eq!(f.env.guard(&f.guard).proposal_count, 1);
}

#[test]
fn ac9_proposal_of_another_guard_is_rejected() {
    let mut a = Fixture::new(2, 1);
    let p = a.operator_propose(noop());
    // Guard thứ hai trong cùng môi trường, cùng guardian.
    let creator = Keypair::new();
    a.env.fund(&creator.pubkey());
    let params = InitGuardParams {
        operator: key(&a.operator.pubkey()),
        guardians: a.guardians.iter().map(|g| key(&g.pubkey())).collect(),
        guardian_threshold: 1,
        operator_delay: OPERATOR_DELAY,
        guardian_delay: GUARDIAN_DELAY,
        fast_track_threshold: 0,
    };
    a.env.send(&[ix_init_guard(&creator.pubkey(), 7, &params)], &[&creator]).unwrap();
    let other = guard_address(&creator.pubkey(), 7);
    let g0 = a.guardian(0);
    let r = a.env.send(&[ix_cancel(&other, &p, &g0.pubkey())], &[&g0]);
    expect_err(r, err::CONSTRAINT_HAS_ONE);
    let r = a.env.send(&[ix_execute(&other, &p)], &[]);
    expect_err(r, err::CONSTRAINT_HAS_ONE);
}

// ---------- AC10 ----------

#[test]
fn ac10_execute_twice_fails() {
    let mut f = Fixture::new(2, 1);
    let p = f.operator_propose(noop());
    f.env.warp(OPERATOR_DELAY);
    f.execute(&p).unwrap();
    expect_err(f.execute(&p), err::NOT_PENDING);
    // Đề xuất đã thực thi không huỷ hay duyệt được nữa.
    let g0 = f.guardian(0);
    expect_err(f.cancel(&p, &g0), err::NOT_PENDING);
    expect_err(f.approve(&p, &g0), err::NOT_PENDING);
}

// ---------- AC11 ----------

#[test]
fn ac11_config_change_waits_for_delay() {
    let mut f = Fixture::new(2, 1);
    let new_op = Keypair::new();
    let change = ConfigChange { operator: Some(key(&new_op.pubkey())), ..Default::default() };
    let p = f.operator_propose(Action::UpdateConfig { change });
    let older = f.operator_propose(noop());

    expect_err(f.execute(&p), err::TOO_EARLY);
    assert_eq!(f.env.guard(&f.guard).operator, f.operator.pubkey());
    f.env.warp(OPERATOR_DELAY);
    f.execute(&p).unwrap();

    let guard = f.env.guard(&f.guard);
    assert_eq!((guard.operator, guard.mode_epoch), (new_op.pubkey(), 1));
    // Đề xuất của operator cũ mất hiệu lực, operator cũ hết quyền.
    expect_err(f.execute(&older), err::STALE_PROPOSAL);
    let old = f.operator.insecure_clone();
    expect_err(f.propose(&old, noop()).map(|_| ()), err::NOT_OPERATOR);
    f.propose(&new_op, noop()).expect("operator mới");
}

#[test]
fn ac11_guardian_change_resets_pending_approvals() {
    let mut f = Fixture::new(3, 2);
    let replacement = Keypair::new();
    let mut list: Vec<_> = f.guardians.iter().map(|g| key(&g.pubkey())).collect();
    list[2] = key(&replacement.pubkey());
    let change = ConfigChange { guardians: Some(list), ..Default::default() };
    let p = f.operator_propose(Action::UpdateConfig { change });
    let pending = f.operator_propose(noop());
    f.approve(&pending, &f.guardian(2)).unwrap();

    f.env.warp(OPERATOR_DELAY);
    f.execute(&p).unwrap();
    let guard = f.env.guard(&f.guard);
    assert_eq!(guard.guardians[2], replacement.pubkey());
    assert_eq!(guard.mode_epoch, 1);
    // Guardian bị gỡ không còn quyền, phiếu cũ không còn tính.
    let removed = f.guardian(2);
    expect_err(f.lockdown(&removed), err::NOT_GUARDIAN);
    expect_err(f.execute(&pending), err::STALE_PROPOSAL);
    f.lockdown(&replacement).expect("guardian mới");
}

#[test]
fn ac11_delay_only_change_keeps_epoch() {
    let mut f = Fixture::new(2, 1);
    let change = ConfigChange { operator_delay: Some(3 * DAY), ..Default::default() };
    let p = f.operator_propose(Action::UpdateConfig { change });
    let pending = f.operator_propose(noop());
    f.env.warp(OPERATOR_DELAY);
    f.execute(&p).unwrap();
    let guard = f.env.guard(&f.guard);
    assert_eq!((guard.operator_delay, guard.mode_epoch), (3 * DAY, 0));
    // Đề xuất đang chờ giữ nguyên eta cũ.
    f.execute(&pending).expect("đề xuất cũ vẫn hợp lệ");
    let next = f.operator_propose(noop());
    let view = f.env.proposal(&next);
    assert_eq!(view.eta, view.created_at + 3 * DAY);
}

#[test]
fn ac11_invalid_config_change_is_rejected_at_propose() {
    let mut f = Fixture::new(2, 1);
    let op = f.operator.insecure_clone();
    let cases = [
        (ConfigChange { operator_delay: Some(HOUR), ..Default::default() }, err::INVALID_OPERATOR_DELAY),
        (ConfigChange { guardian_threshold: Some(3), ..Default::default() }, err::INVALID_THRESHOLD),
        (ConfigChange { guardians: Some(vec![]), ..Default::default() }, err::INVALID_GUARDIANS),
        (ConfigChange { operator: Some(key(&f.guardians[0].pubkey())), ..Default::default() }, err::INVALID_GUARDIANS),
    ];
    for (change, code) in cases {
        expect_err(f.propose(&op, Action::UpdateConfig { change }).map(|_| ()), code);
    }
}

// ---------- AC12 ----------

#[test]
fn ac12_fast_track_with_every_guardian() {
    let mut f = Fixture::new(3, 1);
    let new_op = Keypair::new();
    let change = ConfigChange { operator: Some(key(&new_op.pubkey())), ..Default::default() };
    let p = f.operator_propose(Action::UpdateConfig { change });
    f.approve_all(&p, 3);
    assert_eq!(f.env.proposal(&p).approvals, 0b111);
    f.env.warp(10);
    f.execute(&p).expect("đường nhanh");

    let view = f.env.proposal(&p);
    assert_eq!((view.status, view.fast_track), (STATUS_EXECUTED, true));
    assert_eq!(view.executed_at, f.env.now());
    assert!(view.executed_at < view.eta);
    assert_eq!(f.env.guard(&f.guard).operator, new_op.pubkey());
}

#[test]
fn ac12_all_approvals_after_eta_is_not_fast_track() {
    let mut f = Fixture::new(2, 1);
    let p = f.operator_propose(noop());
    f.approve_all(&p, 2);
    f.env.warp(OPERATOR_DELAY);
    f.execute(&p).unwrap();
    assert!(!f.env.proposal(&p).fast_track);
}

// ---------- AC13 ----------

#[test]
fn ac13_fast_track_refused_with_single_guardian() {
    let mut f = Fixture::new(1, 1);
    let p = f.operator_propose(noop());
    f.approve_all(&p, 1);
    expect_err(f.execute(&p), err::TOO_EARLY);
}

#[test]
fn ac13_fast_track_refused_when_one_vote_missing() {
    let mut f = Fixture::new(3, 1);
    let p = f.operator_propose(noop());
    f.approve_all(&p, 2);
    expect_err(f.execute(&p), err::TOO_EARLY);
    // Duyệt trùng không được tính hai lần.
    expect_err(f.approve(&p, &f.guardian(0)), err::ALREADY_APPROVED);
    expect_err(f.execute(&p), err::TOO_EARLY);
}

#[test]
fn ac13_fast_track_refused_in_lockdown() {
    let mut f = Fixture::new(2, 2);
    let g0 = f.guardian(0);
    let g1 = f.guardian(1);
    let before = f.operator_propose(noop());
    f.approve_all(&before, 2);
    f.lockdown(&g0).unwrap();
    expect_err(f.execute(&before), err::STALE_PROPOSAL);

    // Đề xuất của guardian ở Lockdown đủ mọi phiếu vẫn phải chờ guardian_delay.
    let p = f.propose(&g0, noop()).unwrap();
    f.approve(&p, &g1).unwrap();
    expect_err(f.execute(&p), err::TOO_EARLY);
    f.env.warp(GUARDIAN_DELAY);
    f.execute(&p).unwrap();
    assert!(!f.env.proposal(&p).fast_track);
}

// ---------- Hợp đồng byte cho Watcher ----------

#[test]
fn proposal_layout_matches_data_contract() {
    let mut f = Fixture::new(2, 1);
    let p0 = f.operator_propose(noop());
    let change = ConfigChange { guardians: Some(f.guardians.iter().map(|g| key(&g.pubkey())).collect()), ..Default::default() };
    let p1 = f.operator_propose(Action::UpdateConfig { change });
    let v0 = f.env.proposal(&p0);
    let v1 = f.env.proposal(&p1);
    assert_eq!((v0.index, v1.index), (0, 1));
    assert_eq!((v0.guard, v0.proposer), (f.guard, f.operator.pubkey()));
    assert_eq!((v0.action_tag, v1.action_tag), (0, 4));
    assert_eq!(v0.mode_epoch, 0);
    let (_, bump) = solana_address::Address::find_program_address(
        &[b"proposal", f.guard.as_ref(), &0u64.to_le_bytes()],
        &program_id(),
    );
    assert_eq!(v0.bump, bump);
    assert_eq!(v0.executed_at, 0);
}

// ---------- AC14 (security-review.md G1) ----------

#[test]
fn ac14_compromised_guardian_cannot_veto_its_removal() {
    let mut f = Fixture::new(3, 2);
    let (a, b, c) = (f.guardian(0), f.guardian(1), f.guardian(2));
    // Khoá của guardian C bị lộ: kẻ giữ khoá bật lockdown.
    f.lockdown(&c).unwrap();

    // A và B đề xuất bỏ C. C không huỷ được đề xuất của guardian khác.
    let keep = vec![key(&a.pubkey()), key(&b.pubkey())];
    let change = ConfigChange { guardians: Some(keep), ..Default::default() };
    let remove_c = f.propose(&a, Action::UpdateConfig { change }).unwrap();
    f.approve(&remove_c, &b).unwrap();
    expect_err(f.cancel(&remove_c, &c), err::NOT_ALLOWED_TO_CANCEL);
    f.env.warp(GUARDIAN_DELAY);
    f.execute(&remove_c).expect("đủ threshold, C không chặn được");
    assert_eq!(f.env.guard(&f.guard).guardians, vec![a.pubkey(), b.pubkey()]);

    // Rồi mở lockdown với operator mới. C đã bị bỏ nên không huỷ hay lockdown lại được.
    let new_op = Keypair::new();
    let unlock = f.propose(&a, Action::Unlock { new_operator: Some(key(&new_op.pubkey())) }).unwrap();
    f.approve(&unlock, &b).unwrap();
    expect_err(f.cancel(&unlock, &c), err::NOT_ALLOWED_TO_CANCEL);
    f.env.warp(GUARDIAN_DELAY);
    f.execute(&unlock).unwrap();
    let guard = f.env.guard(&f.guard);
    assert_eq!((guard.mode, guard.operator), (MODE_NORMAL, new_op.pubkey()));
    expect_err(f.lockdown(&c), err::NOT_GUARDIAN);
}

#[test]
fn ac14_guardian_cancels_only_own_guardian_proposal() {
    let mut f = Fixture::new(3, 2);
    let (a, b) = (f.guardian(0), f.guardian(1));
    f.lockdown(&a).unwrap();
    let mine = f.propose(&a, noop()).unwrap();
    expect_err(f.cancel(&mine, &b), err::NOT_ALLOWED_TO_CANCEL);
    f.cancel(&mine, &a).expect("guardian huỷ đề xuất của chính mình");
    assert_eq!(f.env.proposal(&mine).status, STATUS_CANCELLED);
}

#[test]
fn ac14_any_guardian_still_cancels_operator_proposal() {
    let mut f = Fixture::new(3, 2);
    let p = f.operator_propose(noop());
    let c = f.guardian(2);
    f.cancel(&p, &c).expect("guardian bất kỳ huỷ đề xuất của operator");
    assert_eq!(f.env.proposal(&p).status, STATUS_CANCELLED);
}

// ---------- AC15 (security-review.md G2) ----------

#[test]
fn ac15_unlock_requires_a_new_operator() {
    let mut f = Fixture::new(2, 1);
    let g0 = f.guardian(0);
    f.lockdown(&g0).unwrap();
    expect_err(f.propose(&g0, Action::Unlock { new_operator: None }).map(|_| ()), err::UNLOCK_NEEDS_NEW_OPERATOR);
    let same = Action::Unlock { new_operator: Some(key(&f.operator.pubkey())) };
    expect_err(f.propose(&g0, same).map(|_| ()), err::UNLOCK_NEEDS_NEW_OPERATOR);
    // Operator mới hợp lệ thì được, và operator cũ hết quyền sau khi thoát lockdown.
    let new_op = Keypair::new();
    let p = f.propose(&g0, Action::Unlock { new_operator: Some(key(&new_op.pubkey())) }).unwrap();
    f.env.warp(GUARDIAN_DELAY);
    f.execute(&p).unwrap();
    let old = f.operator.insecure_clone();
    expect_err(f.propose(&old, noop()).map(|_| ()), err::NOT_OPERATOR);
}
