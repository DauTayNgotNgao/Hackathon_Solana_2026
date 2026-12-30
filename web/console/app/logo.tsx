/** Logo: chữ A ghép từ lưỡi tấn công (đỏ) và bức tường Guard (trắng). Cùng hình với app/icon.svg. */
export function Logo() {
  return (
    <svg className="logo" viewBox="4 6 40 37" aria-hidden="true">
      <g className="logo-blade" fill="#e01936">
        <path d="M5 42 19.5 7H26v10L15.5 42z" />
        <path d="M18.5 35l3.400-8H26v8z" />
      </g>
      <path fill="#fff" d="M29 7h7l7 7v28h-9l-5-5z" />
    </svg>
  );
}
