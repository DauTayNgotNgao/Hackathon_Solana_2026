//! falcon-keygen new <tên>   sinh khoá guardian Falcon-512 mới
//! falcon-keygen show <tên>  in lại phần công khai (đọc file .pub.json)
use std::process::ExitCode;

use falcon_keygen::{check_name, generate, local_dir, public_path};

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let local = local_dir(std::env::var("LOCAL_DIR").ok(), &std::env::current_dir().expect("cwd"));
    let result = match args.as_slice() {
        [cmd, name] if cmd == "new" => generate(&local, name).map(|info| {
            println!("Đã sinh khoá guardian Falcon-512 \"{name}\".");
            println!("Địa chỉ Vector (dùng làm guardian): {}", info.vector_address);
            println!("Phần công khai: {}", public_path(&local, name).display());
            println!("Khoá riêng nằm trong {}/secrets/falcon/ — không commit, không gửi cho ai.", local.display());
            println!("Lưu ý: tài khoản Vector phải được tạo (Initialize, giao dịch V1) trước khi guardian ký được.");
        }),
        [cmd, name] if cmd == "show" => check_name(name)
            .and_then(|_| std::fs::read_to_string(public_path(&local, name)).map_err(|e| e.to_string()))
            .map(|json| print!("{json}")),
        _ => Err("cách dùng: falcon-keygen new <tên> | falcon-keygen show <tên>".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("lỗi: {e}");
            ExitCode::FAILURE
        }
    }
}
