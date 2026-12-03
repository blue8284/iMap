import { $, apiFetch, showToast } from "./api.js";
import { fitMapToVisible } from "./map.js";
import { state } from "./state.js";
import { h, openForm, option, report } from "./workspace_dialog.js";

let catalog = [];
let selectionRequest = 0;

export async function loadCollections() {
  $("collection-controls").hidden = !state.user;
  $("place-selection").hidden = !state.user;
  const user = state.user;
  const result = user ? await apiFetch("/collections") : { collections: [] };
  if (state.user !== user) return;
  catalog = result.collections;
  const groups = [["Của tôi", catalog.filter((c) => c.is_owner)], ["Được chia sẻ", catalog.filter((c) => !c.is_owner)]];
  $("collection-select").innerHTML = option("", "Tất cả địa điểm") + groups.map(([name, items]) =>
    `<optgroup label="${name}">${items.map((c) => option(c.id, c.is_owner ? c.name : `${c.name} · ${c.owner_name}`)).join("")}</optgroup>`).join("");
  $("collection-select").value = state.collection?.id || "";
}

async function selectCollection(id, render, fit = true) {
  const request = ++selectionRequest;
  state.collection = null;
  $("collection-snapshot").disabled = false;
  state.selectedPlaceId = null;
  state.selectedPlaces.clear();
  $("collection-actions").hidden = true;
  render();
  if (id) {
    const collection = await apiFetch(`/collections/${id}`);
    if (request !== selectionRequest || !state.user) return;
    state.collection = collection;
    $("collection-actions").hidden = !collection.is_owner;
    $("collection-snapshot").disabled = !collection.is_owner;
  }
  $("collection-select").value = state.collection?.id || "";
  render();
  if (fit) fitMapToVisible();
}

export async function refreshCollection(render) {
  const current = state.collection;
  if (!current) return;
  const request = selectionRequest;
  try {
    const next = await apiFetch(`/collections/${current.id}`);
    if (request !== selectionRequest || state.collection !== current) return;
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    state.collection = next;
    for (const [id] of state.selectedPlaces) {
      if (!next.places.some((place) => place.id === id && !place.unavailable)) state.selectedPlaces.delete(id);
    }
    render();
  } catch (err) {
    if (request !== selectionRequest || state.collection !== current) return;
    if (err.status !== 404 && err.status !== 401) throw err;
    await selectCollection("", render, false);
    await loadCollections();
  }
}

function placesChecklist(places, selected) {
  if (!places.length) return '<p class="muted">Chưa có địa điểm.</p>';
  return `<div class="choice-list">${places.map((place) => `<label class="check-row">
    <input type="checkbox" name="place" value="${h(place.id)}" ${selected.has(place.id) ? "checked" : ""}>
    <span>${h(place.name)} <small>${h(place.address)}</small></span></label>`).join("")}</div>`;
}

function collectionEditor(collection, initial, render) {
  const places = [...initial, ...state.places.filter((p) => !initial.some((item) => item.id === p.id))];
  const form = openForm(collection ? "Sửa bộ sưu tập" : "Tạo bộ sưu tập",
    `<label>Tên bộ sưu tập <input name="name" value="${h(collection?.name)}" required maxlength="120"></label>
     <label>Tìm trong danh sách <input name="place_search" type="search"></label>
     ${placesChecklist(places, new Set(initial.map((p) => p.id)))}
     ${collection ? '<button type="button" id="delete-collection" class="btn btn-danger">Xóa bộ sưu tập</button>' : ""}`, async (data) => {
      const saved = await apiFetch(collection ? `/collections/${collection.id}` : "/collections", {
        method: collection ? "PUT" : "POST", body: { name: data.get("name").trim(), place_ids: data.getAll("place") },
      });
      await loadCollections();
      await selectCollection(collection?.id || saved.id, render);
    });
  form.elements.place_search.oninput = () => filterPlaceChoices(form, form.elements.place_search.value);
  if (collection) $("delete-collection").onclick = () => report(async () => {
    if (!confirm(`Xóa bộ sưu tập “${collection.name}”?`)) return;
    await apiFetch(`/collections/${collection.id}`, { method: "DELETE" });
    await selectCollection("", render);
    await loadCollections();
    $("workspace-dialog").close();
  });
}

function shareCollection(collection, render) {
  const path = `/collections/${collection.id}`;
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set("collection", collection.id);
  const form = openForm("Chia sẻ bộ sưu tập",
    `<p>Người xem thấy tên, ghim và địa chỉ của các địa điểm dưới đây.</p>
    <ul class="preview-list">${collection.places.map((p) => `<li>${h(p.name)} ${h(p.address)}</li>`).join("")}</ul>
    <label>Tên tài khoản người xem <input name="username" required maxlength="64" placeholder="@username"></label>
    <ul class="clean-list">${(collection.viewers || []).map((v) =>
      `<li><span>@${h(v.username)}</span><button type="button" class="btn-xs" data-revoke="${h(v.id)}">Thu hồi</button></li>`).join("")}</ul>
    <button type="button" class="btn btn-ghost" id="collection-copy-link">Sao chép link</button>`,
    async (data) => {
      await apiFetch(path + "/viewers", { method: "POST", body: { username: data.get("username") } });
      await selectCollection(collection.id, render, false);
      shareCollection(state.collection, render);
      return false;
    }, "Cấp quyền xem");
  form.querySelectorAll("[data-revoke]").forEach((button) => {
    button.onclick = () => report(async () => {
      await apiFetch(path + "/viewers/" + button.dataset.revoke, { method: "DELETE" });
      await selectCollection(collection.id, render, false);
      shareCollection(state.collection, render);
    });
  });
  $("collection-copy-link").onclick = () => report(async () => {
    await navigator.clipboard.writeText(url);
    showToast("Đã sao chép liên kết bộ sưu tập");
  });
}

export function filterPlaceChoices(form, term) {
  const query = term.trim().toLocaleLowerCase("vi");
  form.querySelectorAll(".choice-list label").forEach((label) => {
    label.hidden = !label.textContent.toLocaleLowerCase("vi").includes(query);
  });
}

export function initCollections(render, onAdd) {
  $("collection-select").onchange = (ev) => report(() => selectCollection(ev.target.value, render));
  $("collection-snapshot").onclick = () => collectionEditor(null, state.filteredPlaces.filter((p) => p.lat != null), render);
  $("collection-edit").onclick = () => collectionEditor(state.collection, state.collection.places, render);
  $("collection-share").onclick = () => shareCollection(state.collection, render);
  $("btn-pick-places").onclick = () => {
    state.selectMultiple = !state.selectMultiple;
    state.selectedPlaces.clear();
    render();
  };
  $("btn-batch-trip").onclick = () => onAdd([...state.selectedPlaces.values()]);
  return (id) => selectCollection(id, render);
}

export async function collectionPlacePicker(onPick) {
  await loadCollections();
  const form = openForm("Thêm điểm từ Collections", `
    <label>Bộ sưu tập <select name="collection">${$("collection-select").innerHTML}</select></label>
    <label>Tìm địa điểm <input name="place_search" type="search"></label>
    <div id="place-picker-choices">${placesChecklist(state.places, new Set())}</div>`, (data, form) => {
      const ids = data.getAll("place");
      if (!ids.length) throw new Error("Hãy chọn ít nhất một ghim.");
      const collection = catalog.find((item) => item.id === form.elements.collection.value);
      return onPick(ids.map((id) => ({ id, collection_id: collection?.is_owner ? undefined : collection?.id })));
    }, "Thêm vào tuyến");
  let request = 0;
  form.elements.place_search.oninput = () => filterPlaceChoices(form, form.elements.place_search.value);
  form.elements.collection.onchange = () => report(async () => {
    const id = form.elements.collection.value;
    const version = ++request;
    const box = $("place-picker-choices");
    box.textContent = "Đang tải địa điểm…";
    const places = id ? (await apiFetch(`/collections/${id}`)).places : state.places;
    if (version !== request || !box.isConnected) return;
    box.innerHTML = placesChecklist(places.filter((p) => !p.unavailable), new Set());
    filterPlaceChoices(form, form.elements.place_search.value);
  });
}
