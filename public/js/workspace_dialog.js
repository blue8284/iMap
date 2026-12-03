import { $, escapeHTML, showToast } from "./api.js";

export const h = escapeHTML;

export function option(value, label, selected = false) {
  return `<option value="${h(value)}"${selected ? " selected" : ""}>${h(label)}</option>`;
}

export async function report(action) {
  try {
    await action();
  } catch (err) {
    showToast(err.message);
  }
}

export function openForm(title, fields, onSave, saveLabel = "Lưu") {
  const dialog = $("workspace-dialog");
  const form = $("workspace-form");
  const error = $("workspace-form-error");
  const submit = $("workspace-form-save");
  $("workspace-dialog-title").textContent = title;
  $("workspace-form-fields").innerHTML = fields;
  error.textContent = "";
  submit.textContent = saveLabel;
  submit.hidden = !onSave;
  submit.disabled = false;
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!onSave || submit.disabled) return;
    error.textContent = "";
    submit.disabled = true;
    try {
      if (await onSave(new FormData(form), form) !== false && dialog.open) dialog.close();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  };
  if (!dialog.open) dialog.showModal();
  return form;
}

export function priceFields(price, legend) {
  return `<legend>${h(legend)}</legend>
    <div class="field-grid">
      <label>Từ <input name="price_min" type="number" min="0" max="1000000000000" step="1" value="${h(price?.minimum)}"></label>
      <label>Đến <input name="price_max" type="number" min="0" max="1000000000000" step="1" value="${h(price?.maximum)}"></label>
      <label>Đơn vị <select name="price_unit">${option("person", "Mỗi người", price?.unit === "person")}${option("group", "Cả nhóm", price?.unit === "group")}</select></label>
      <label>Tiền tệ <input name="price_currency" maxlength="3" pattern="[A-Za-z]{3}" value="${h(price?.currency || "VND")}"></label>
    </div>
    <label>Ghi chú chi phí <input name="price_note" maxlength="160" value="${h(price?.note)}"></label>`;
}

export function readPrice(data) {
  const min = data.get("price_min");
  const max = data.get("price_max");
  if (!min && !max) return null;
  if (!min || (max && Number(max) < Number(min))) throw new Error("Nhập giá tối thiểu và kiểm tra khoảng giá.");
  return { minimum: Number(min), maximum: max ? Number(max) : null, unit: data.get("price_unit"),
    currency: (data.get("price_currency") || "VND").toUpperCase(), note: data.get("price_note") };
}

export function formatPrice(min, max, currency) {
  const amounts = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 });
  return `${amounts.format(min)}${max == null || max === min ? "" : "–" + amounts.format(max)} ${currency}`;
}

export function formatUnitPrice(price) {
  if (price.minimum === 0 && !price.maximum) return "Miễn phí";
  return `${formatPrice(price.minimum, price.maximum, price.currency)} / ${price.unit === "person" ? "người" : "nhóm"}`;
}
