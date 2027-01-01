//! falcon-keygen new <tên>      sinh khoá guardian Falcon-512 mới, mã hoá bằng mật khẩu
//! falcon-keygen encrypt <tên>  đặt mật khẩu cho file khoá cũ chưa mã hoá
//! falcon-keygen show <tên>     in lại phần công khai (đọc file .pub.json)
use std::process::ExitCode;

use falcon_keygen::{check_name, encrypt_existing, generate, local_dir, new_passphrase, public_path, PublicInfo};

const USAGE: &str = "cách dùng: falcon-keygen new <tên> [--no-passphrase] | falcon-keygen encrypt <tên> | falcon-keygen show <tên>";

fn new_key(local: &std::path::Path, name: &str, plain: bool) -> Result<PublicInfo, String> {
    let passphrase = if plain { None } else { Some(new_passphrase()?) };
    generate(local, name, passphrase.as_ref().map(|p| p.as_str()))
}

fn main() -> ExitCode {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let before = args.len();
    args.retain(|a| a != "--no-passphrase");
    let plain = args.len() != before;
    let local = local_dir(std::env::var("LOCAL_DIR").ok(), &std::env::current_dir().expect("cwd"));
    let result = match args.as_slice() {
        [cmd, name] if cmd == "new" => new_key(&local, name, plain).map(|info| {
            println!("Đã sinh khoá guardian Falcon-512 \"{name}\".");
            println!("Địa chỉ Vector (dùng làm guardian): {}", info.vector_address);
            println!("Phần công khai: {}", public_path(&local, name).display());
            println!("Khoá riêng nằm trong {}/secrets/falcon/ — không commit, không gửi cho ai.", local.display());
            if plain {
                println!("CHÚ Ý: file khoá KHÔNG có mật khẩu, ai đọc được file là dùng được khoá.");
            } else {
                println!("Quên mật khẩu là mất khoá: không có cách lấy lại.");
            }
            println!("Lưu ý: tài khoản Vector phải được tạo (Initialize, giao dịch V1) trước khi guardian ký được.");
        }),
        [cmd, name] if cmd == "encrypt" => new_passphrase().and_then(|p| encrypt_existing(&local, name, &p)).map(|_| {
            println!("Đã đặt mật khẩu cho khoá \"{name}\". Bản sao lưu cũ (nếu có) vẫn chưa mã hoá, hãy tự xoá.");
        }),
        [cmd, name] if cmd == "show" => check_name(name)
            .and_then(|_| std::fs::read_to_string(public_path(&local, name)).map_err(|e| e.to_string()))
            .map(|json| print!("{json}")),
        _ => Err(USAGE.into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("lỗi: {e}");
            ExitCode::FAILURE
        }
    }
}
