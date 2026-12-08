const password = document.querySelector("#password");
const visibility = document.querySelector("#visibility");

visibility.hidden = false;
visibility.addEventListener("click", () => {
  const show = password.type === "password";
  password.type = show ? "text" : "password";
  visibility.textContent = show ? "隐藏密码" : "显示密码";
});
