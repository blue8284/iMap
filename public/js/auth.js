import { $, apiFetch, showToast } from "./api.js";
import { state } from "./state.js";

export function renderAuthButton() {
  const btn = $("btn-auth");
  if (state.user) {
    btn.textContent = `@${state.user.username}`;
    btn.title = state.user.display_name;
  } else {
    btn.textContent = "Đăng nhập";
    btn.title = "Đăng nhập để lưu dữ liệu cá nhân";
  }
  const optPublic = $("opt-public");
  if (optPublic) optPublic.hidden = state.user?.role !== "admin";
}

export function openAuthDialog() {
  $("login-error").textContent = "";
  const signedIn = Boolean(state.user);
  $("auth-logged-out").hidden = signedIn;
  $("auth-logged-in").hidden = !signedIn;
  $("auth-title").textContent = signedIn ? "Tài khoản iMap" : "Đăng nhập iMap";
  if (signedIn) {
    const roleLabel = state.user.role === "admin" ? "Quản trị" : "Thành viên";
    $("profile-name").textContent = `${state.user.display_name} (${roleLabel})`;
    $("profile-username").textContent = `@${state.user.username}`;
    $("profile-user-id").value = state.user.id;
  }
  $("auth-dialog").showModal();
}

export async function refreshSession() {
  const res = await apiFetch("/auth/me");
  state.user = res.signed_in ? res.user : null;
  renderAuthButton();
}

export function initAuth(onAuthChanged) {
  $("btn-auth").onclick = openAuthDialog;

  $("login-form").onsubmit = async (ev) => {
    ev.preventDefault();
    $("login-error").textContent = "";
    const form = ev.currentTarget;
    try {
      const res = await apiFetch("/auth/login", {
        method: "POST",
        body: {
          username: form.elements.username.value.trim(),
          passcode: form.elements.passcode.value,
        },
      });
      state.user = res.user;
      renderAuthButton();
      $("auth-dialog").close();
      showToast(`Đã đăng nhập: @${res.user.username}`);
      await onAuthChanged();
    } catch (err) {
      $("login-error").textContent = err.message;
    }
  };

  for (const btn of document.querySelectorAll("[data-demo-login]")) {
    btn.onclick = () => {
      const form = $("login-form");
      form.elements.username.value = btn.dataset.demoLogin;
      form.elements.passcode.value = btn.dataset.demoPass;
      form.requestSubmit();
    };
  }

  $("btn-copy-uid").onclick = async () => {
    try {
      await navigator.clipboard.writeText($("profile-user-id").value);
      showToast("Đã sao chép User ID");
    } catch {
      $("profile-user-id").select();
    }
  };

  $("btn-logout").onclick = async () => {
    await apiFetch("/auth/logout", { method: "POST" });
    state.user = null;
    renderAuthButton();
    $("auth-dialog").close();
    showToast("Đã đăng xuất");
    await onAuthChanged();
  };
}
