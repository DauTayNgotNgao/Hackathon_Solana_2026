//! In ra identity Vector (khoá công khai Falcon-512 đã "prepare") và địa chỉ tài khoản Vector của một khoá công khai.
//! Chỉ nhận khoá CÔNG KHAI (897 byte, hex). Dùng để sinh hằng số khoá demo cho trang diễn tập của Console.
//!
//!   cargo run --release --example vector_identity -- <public_key_hex>
use vector_falcon512::{prepare, ID as FALCON512};
use vector_signer::find_vector_pda;

fn main() {
    let hex = std::env::args().nth(1).expect("thiếu khoá công khai dạng hex");
    let bytes: Vec<u8> = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect();
    let wire: [u8; 897] = bytes.try_into().expect("khoá công khai Falcon-512 phải dài 897 byte");
    let identity = prepare(&wire).expect("khoá công khai không hợp lệ");
    let (vector, _) = find_vector_pda(&FALCON512, &identity);
    let identity_hex: String = identity.iter().map(|b| format!("{b:02x}")).collect();
    println!("{{\"identity_len\":{},\"vector\":\"{}\",\"identity_hex\":\"{}\"}}", identity.len(), vector, identity_hex);
}
