use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::process::ExitCode;

use falcon_guardian::guard::{proposal_address, show, Guard, Proposal};
use falcon_guardian::plan::{self, Plan};
use falcon_guardian::rpc::Rpc;
use falcon_guardian::tx::{parse_payer, wire, Guardian};
use falcon_keygen::{check_name, local_dir, read_secret, secret_path};
use solana_address::Address;
use vector_signer::ID as VECTOR;

const USAGE: &str = "\
falcon-guardian status --guard <địa chỉ>
falcon-guardian lockdown <tên khoá> --guard <địa chỉ> --payer <file>
falcon-guardian unlock <tên khoá> --guard <địa chỉ> --payer <file> --new-operator <địa chỉ>
falcon-guardian approve <tên khoá> --guard <địa chỉ> --payer <file> --proposal <số>
falcon-guardian cancel <tên khoá> --guard <địa chỉ> --payer <file> --proposal <số>

  --payer     keypair Solana CLI, chỉ trả phí
  --rpc       mặc định FALCON_GUARDIAN_RPC, không có thì devnet công khai
  --dry-run   ký và mô phỏng, không gửi
  --confirm   4 ký tự xác nhận, thay cho việc gõ khi được hỏi";

struct Args {
    command: String,
    name: Option<String>,
    options: HashMap<String, String>,
    dry_run: bool,
}

fn parse_args(args: impl Iterator<Item = String>) -> Result<Args, String> {
    const KNOWN: [&str; 6] = ["guard", "payer", "rpc", "new-operator", "proposal", "confirm"];
    let mut words = vec![];
    let mut options = HashMap::new();
    let mut dry_run = false;
    let mut args = args;
    while let Some(arg) = args.next() {
        match arg.strip_prefix("--") {
            Some("dry-run") => dry_run = true,
            Some(key) if KNOWN.contains(&key) => {
                let value = args.next().ok_or(format!("--{key} thiếu giá trị"))?;
                if options.insert(key.to_string(), value).is_some() {
                    return Err(format!("--{key} bị lặp"));
                }
            }
            Some(key) => return Err(format!("không có tuỳ chọn --{key}")),
            None => words.push(arg),
        }
    }
    let mut words = words.into_iter();
    let parsed = Args { command: words.next().ok_or(USAGE)?, name: words.next(), options, dry_run };
    if words.next().is_some() {
        return Err(USAGE.into());
    }
    Ok(parsed)
}

impl Args {
    fn get(&self, key: &str) -> Result<&str, String> {
        self.options.get(key).map(String::as_str).ok_or(format!("thiếu --{key}\n\n{USAGE}"))
    }
    fn address(&self, key: &str) -> Result<Address, String> {
        self.get(key)?.parse().map_err(|_| format!("--{key} không phải địa chỉ hợp lệ"))
    }
    fn index(&self) -> Result<u64, String> {
        self.get("proposal")?.parse().map_err(|_| "--proposal phải là một số".into())
    }
}

fn read_guard(rpc: &Rpc, at: &Address) -> Result<Guard, String> {
    let account = rpc.accounts(&[*at])?.1.remove(0).ok_or("không có account ở địa chỉ Guard")?;
    Guard::parse(&account.owner, &account.data)
}

fn read_proposal(rpc: &Rpc, at: &Address, index: u64) -> Result<Proposal, String> {
    let account = rpc.accounts(&[proposal_address(at, index)])?.1.remove(0).ok_or(format!("không có đề xuất #{index}"))?;
    Proposal::parse(&account.owner, &account.data, at, index)
}

fn status(rpc: &Rpc, at: &Address) -> Result<(), String> {
    let guard = read_guard(rpc, at)?;
    println!("Guard {at}: {}", if guard.locked() { "LOCKDOWN" } else { "bình thường" });
    println!("Operator: {}", show(&guard.operator));
    println!("Guardian (cần {} phiếu):", guard.guardian_threshold);
    if guard.guardian_count >= 2 {
        let k = if guard.fast_track_threshold == 0 { guard.guardian_count } else { guard.fast_track_threshold };
        println!("Vá khẩn cấp không chờ time lock: cần {k} phiếu");
    }
    guard.active().iter().for_each(|g| println!("  {}", show(g)));
    let first = guard.proposal_count.saturating_sub(50);
    let indexes: Vec<u64> = (first..guard.proposal_count).collect();
    let mut live = 0;
    if !indexes.is_empty() {
        let addresses: Vec<Address> = indexes.iter().map(|i| proposal_address(at, *i)).collect();
        for (index, account) in indexes.iter().zip(rpc.accounts(&addresses)?.1) {
            let Some(account) = account else { continue };
            let p = match Proposal::parse(&account.owner, &account.data, at, *index) {
                Ok(p) => p,
                Err(e) => {
                    println!("Đề xuất #{index}: không đọc được ({e})");
                    continue;
                }
            };
            if !p.live(&guard) {
                continue;
            }
            live += 1;
            println!("Đề xuất #{index}, {} phiếu, thực thi được từ unix {}:", p.approvals.count_ones(), p.eta);
            p.action.describe().iter().for_each(|l| println!("  {l}"));
        }
    }
    println!("{live} đề xuất còn hiệu lực (xem {} đề xuất gần nhất).", indexes.len());
    Ok(())
}

fn confirm(plan: &Plan, given: Option<&String>) -> Result<(), String> {
    println!("Sắp ký:");
    plan.lines.iter().for_each(|l| println!("  {l}"));
    let typed = match given {
        Some(code) => code.clone(),
        None => {
            print!("Gõ lại 4 ký tự cuối của {} để ký: ", plan.subject);
            std::io::stdout().flush().map_err(|e| e.to_string())?;
            let mut line = String::new();
            std::io::stdin().lock().read_line(&mut line).map_err(|e| e.to_string())?;
            line
        }
    };
    if plan::confirmed(&typed, &plan.subject) { Ok(()) } else { Err("xác nhận không khớp, không ký gì".into()) }
}

fn run() -> Result<(), String> {
    let args = parse_args(std::env::args().skip(1))?;
    let url = args.options.get("rpc").cloned().or_else(|| std::env::var("FALCON_GUARDIAN_RPC").ok());
    let rpc = Rpc::new(url.as_deref().unwrap_or("https://api.devnet.solana.com"));
    if !["status", "lockdown", "unlock", "approve", "cancel"].contains(&args.command.as_str()) {
        return Err(USAGE.into());
    }
    let at = args.address("guard")?;
    if args.command == "status" {
        return status(&rpc, &at);
    }

    let name = args.name.as_deref().ok_or(USAGE)?;
    check_name(name)?;
    let payer = parse_payer(&std::fs::read_to_string(args.get("payer")?).map_err(|e| format!("không đọc được --payer: {e}"))?)?;
    let payer_address = Address::new_from_array(payer.verifying_key().to_bytes());
    let local = local_dir(std::env::var("LOCAL_DIR").ok(), &std::env::current_dir().map_err(|e| e.to_string())?);
    let (sk, pk) = read_secret(&secret_path(&local, name)).map_err(|e| format!("không đọc được khoá \"{name}\": {e}"))?;
    let me = Guardian::new(name, sk, &pk)?;

    rpc.refuse_mainnet()?;
    let guard = read_guard(&rpc, &at)?;
    let plan = match args.command.as_str() {
        "lockdown" => plan::lockdown(&at, &guard, &me.address)?,
        "unlock" => plan::unlock(&at, &guard, &me.address, &payer_address, &args.address("new-operator")?)?,
        "approve" => plan::approve(&at, &guard, &me.address, args.index()?, &read_proposal(&rpc, &at, args.index()?)?)?,
        _ => plan::cancel(&at, &guard, &me.address, args.index()?, &read_proposal(&rpc, &at, args.index()?)?)?,
    };
    confirm(&plan, args.options.get("confirm"))?;

    // Đọc nonce sau khi người dùng xác nhận: chữ ký chỉ sống khoảng 2 phút.
    let (slot, mut accounts) = rpc.accounts(&[me.address])?;
    let vector = accounts.remove(0).filter(|a| a.owner == VECTOR.to_string() && a.data.len() >= 32).ok_or(format!(
        "chưa có tài khoản Vector {}. Tạo ở trang Tạo Guard của Console bằng file {name}.pub.json",
        me.address
    ))?;
    let nonce: [u8; 32] = vector.data[..32].try_into().unwrap();
    let signed = me.sign(nonce, slot, &payer_address, plan.instruction)?;
    let bytes = wire(&payer, &signed, &rpc.blockhash()?)?;
    let units = rpc.simulate(&bytes)?;
    println!("Mô phỏng đạt: {units} CU, {} byte.", bytes.len());
    if args.dry_run {
        println!("--dry-run: không gửi.");
        return Ok(());
    }
    println!("Đã xác nhận: {}", rpc.send(&bytes)?);

    // Đọc lại chain, không tin mỗi trạng thái giao dịch.
    let after = read_guard(&rpc, &at)?;
    let index = if args.command == "unlock" { guard.proposal_count } else { args.index().unwrap_or(0) };
    let ok = match args.command.as_str() {
        "lockdown" => after.locked(),
        "cancel" => read_proposal(&rpc, &at, index)?.status == 2,
        _ => {
            let bit = guard.index_of(&me.address).map_or(0, |i| 1u8 << i);
            read_proposal(&rpc, &at, index)?.approvals & bit != 0
        }
    };
    if !ok {
        return Err("giao dịch đã xác nhận nhưng chain chưa đổi như mong đợi; chạy lệnh status".into());
    }
    match args.command.as_str() {
        "lockdown" => println!("Guard đang lockdown."),
        "cancel" => println!("Đã huỷ đề xuất #{index}."),
        _ => println!("Đề xuất #{index} đã có phiếu của bạn."),
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("lỗi: {e}");
            ExitCode::FAILURE
        }
    }
}
