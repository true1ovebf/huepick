// Huepick — палитра из картинки и проверка контраста.
// Всё считается локально в браузере: файлы никуда не отправляются.

"use strict";

/* ---------- Элементы страницы ---------- */
const byId = (id) => document.getElementById(id);

const dropzone = byId("dropzone");
const fileInput = byId("fileInput");
const previewBox = byId("previewBox");
const previewImg = byId("previewImg");
const loadingBox = byId("loadingBox");
const replaceBtn = byId("replaceBtn");
const removeBtn = byId("removeBtn");
const paletteRow = byId("paletteRow");
const paletteEmpty = byId("paletteEmpty");
const rebuildBtn = byId("rebuildBtn");
const contrastPreview = byId("contrastPreview");
const ratioValue = byId("ratioValue");
const badgeAaNormal = byId("badgeAaNormal");
const badgeAaLarge = byId("badgeAaLarge");
const badgeAaaNormal = byId("badgeAaaNormal");
const badgeAaaLarge = byId("badgeAaaLarge");
const cssCode = byId("cssCode");
const cssEmpty = byId("cssEmpty");
const copyCssBtn = byId("copyCssBtn");
const downloadCssBtn = byId("downloadCssBtn");

const MAX_FILE_SIZE = 15 * 1024 * 1024; // 15 МБ

const state = {
  imageUrl: null,   // object URL текущей картинки; освобождаем при замене
  pixels: null,     // пиксели уменьшенной копии — нужны для пересборки палитры
  palette: [],      // до 5 HEX-цветов
  textColor: "#1B1726",
  bgColor: "#F6F3EE",
};

/* ---------- Тост ---------- */
let toastTimer = null;
function showToast(text) {
  const toast = byId("toast");
  toast.textContent = text;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 1800);
}

/* ---------- Копирование (clipboard + запасной способ для file://) ---------- */
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (err) {
    // на file:// доступ к буферу может быть запрещён — пробуем запасной способ
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch (err) { ok = false; }
  area.remove();
  return ok;
}

/* ===== Цвет, контраст и палитра: чистые функции без DOM ===== */

function clampByte(n) {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbToHex(r, g, b) {
  const parts = [r, g, b].map((v) => clampByte(v).toString(16).padStart(2, "0"));
  return ("#" + parts.join("")).toUpperCase();
}

function hexToRgb(hex) {
  const h = hex.replace("#", "");
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

// Приводит ввод пользователя к виду #RRGGBB; возвращает null, если это не HEX
function normalizeHex(value) {
  let h = value.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(h)) {
    h = h.split("").map((c) => c + c).join("");
  }
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return "#" + h.toUpperCase();
}

// Относительная яркость по WCAG: сначала «линеаризуем» каждый канал
function linearChannel(v) {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function luminance(hex) {
  const rgb = hexToRgb(hex);
  return 0.2126 * linearChannel(rgb.r) + 0.7152 * linearChannel(rgb.g) + 0.0722 * linearChannel(rgb.b);
}

function contrastRatio(hexA, hexB) {
  const a = luminance(hexA);
  const b = luminance(hexB);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

// Собираем непрозрачные пиксели в список [r, g, b]
function collectPixels(imageData) {
  const px = imageData.data;
  const out = [];
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue; // прозрачные пропускаем
    out.push([px[i], px[i + 1], px[i + 2]]);
  }
  return out;
}

// Какой канал (R, G или B) сильнее всего «растянут» в коробке цветов
function widestChannel(box) {
  const mins = [255, 255, 255];
  const maxs = [0, 0, 0];
  for (const p of box) {
    for (let c = 0; c < 3; c++) {
      if (p[c] < mins[c]) mins[c] = p[c];
      if (p[c] > maxs[c]) maxs[c] = p[c];
    }
  }
  let channel = 0;
  let range = -1;
  for (let c = 0; c < 3; c++) {
    const r = maxs[c] - mins[c];
    if (r > range) { range = r; channel = c; }
  }
  return { channel: channel, range: range };
}

function averageColor(box) {
  let r = 0, g = 0, b = 0;
  for (const p of box) { r += p[0]; g += p[1]; b += p[2]; }
  const n = box.length;
  return [r / n, g / n, b / n];
}

// Median cut: делим облако цветов по самому широкому каналу по медиане,
// пока не получится count коробок. Детерминированно и понятно.
function medianCut(pixels, count) {
  if (pixels.length === 0) return [];
  const boxes = [pixels];
  while (boxes.length < count) {
    let best = -1;
    let bestRange = 0;
    let bestChannel = 0;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].length < 2) continue;
      const info = widestChannel(boxes[i]);
      if (info.range > bestRange) {
        bestRange = info.range;
        best = i;
        bestChannel = info.channel;
      }
    }
    if (best === -1) break; // все цвета одинаковые — делить нечего
    const box = boxes[best];
    box.sort((a, b) => a[bestChannel] - b[bestChannel]);
    const mid = Math.floor(box.length / 2);
    boxes.splice(best, 1, box.slice(0, mid), box.slice(mid));
  }
  return boxes.map(averageColor);
}

function colorDistance(a, b) {
  const dr = a[0] - b[0], dg = a[1] - b[1], db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

// Смешать цвет с другим в доле t (0..1)
function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

// Доводим результат до 5 цветов: сортировка по яркости, без почти-дублей,
// при нехватке добираем оттенками (смесь с чёрным и белым)
function finishPalette(colors) {
  const byLight = (a, b) =>
    (0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2]) -
    (0.2126 * b[0] + 0.7152 * b[1] + 0.0722 * b[2]);
  const unique = [];
  for (const c of colors.slice().sort(byLight)) {
    if (!unique.some((u) => colorDistance(u, c) < 12)) unique.push(c);
  }
  if (unique.length === 0) unique.push([128, 128, 128]);
  const base = unique[0];
  const steps = [0.2, 0.35, 0.5, 0.65, 0.8];
  for (const t of steps) {
    if (unique.length >= 5) break;
    for (const target of [[0, 0, 0], [255, 255, 255]]) {
      if (unique.length >= 5) break;
      const c = mix(base, target, t);
      if (!unique.some((u) => colorDistance(u, c) < 12)) unique.push(c);
    }
  }
  return unique.sort(byLight).slice(0, 5).map((c) => rgbToHex(c[0], c[1], c[2]));
}

/* ===== Ниже — работа со страницей ===== */

// Уменьшаем картинку до 128px по большей стороне и читаем пиксели
function drawSmall(img) {
  const maxSide = 128;
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

function rebuildPalette(randomize) {
  if (!state.pixels || state.pixels.length === 0) return;
  let pixels = state.pixels;
  if (randomize) {
    // при пересборке берём случайные ~70% пикселей, чтобы палитра могла немного измениться
    const sample = pixels.filter(() => Math.random() < 0.7);
    if (sample.length >= 10) pixels = sample;
  }
  state.palette = finishPalette(medianCut(pixels, 5));
  renderPalette();
  renderColorSelects();
  renderCss();
}

function renderPalette() {
  paletteRow.innerHTML = "";
  state.palette.forEach((hex) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "swatch";
    btn.setAttribute("aria-label", "Скопировать " + hex);
    const chip = document.createElement("span");
    chip.className = "swatch-color";
    chip.style.background = hex;
    const label = document.createElement("span");
    label.className = "swatch-hex";
    label.textContent = hex;
    btn.append(chip, label);
    btn.addEventListener("click", async () => {
      const ok = await copyText(hex);
      showToast(ok ? "Скопировано" : "Не удалось скопировать");
    });
    paletteRow.appendChild(btn);
  });
  const hasPalette = state.palette.length > 0;
  paletteRow.hidden = !hasPalette;
  paletteEmpty.hidden = hasPalette;
  rebuildBtn.disabled = !state.pixels;
}

function fillSelect(select, currentHex) {
  select.innerHTML = "";
  const custom = document.createElement("option");
  custom.value = "custom";
  custom.textContent = "Вручную";
  select.appendChild(custom);
  state.palette.forEach((hex) => {
    const opt = document.createElement("option");
    opt.value = hex;
    opt.textContent = hex;
    select.appendChild(opt);
  });
  select.value = state.palette.includes(currentHex) ? currentHex : "custom";
}

function renderColorSelects() {
  fillSelect(byId("textSelect"), state.textColor);
  fillSelect(byId("bgSelect"), state.bgColor);
}

function setBadge(el, label, passed) {
  el.textContent = label + " — " + (passed ? "пройдено" : "не пройдено");
  el.classList.toggle("fail", !passed);
}

function updateContrast() {
  const ratio = contrastRatio(state.textColor, state.bgColor);
  ratioValue.textContent = ratio.toFixed(2) + " : 1";
  contrastPreview.style.background = state.bgColor;
  contrastPreview.style.color = state.textColor;
  setBadge(badgeAaNormal, "AA обычный", ratio >= 4.5);
  setBadge(badgeAaLarge, "AA крупный", ratio >= 3);
  setBadge(badgeAaaNormal, "AAA обычный", ratio >= 7);
  setBadge(badgeAaaLarge, "AAA крупный", ratio >= 4.5);
  renderCss(); // --text и --bg могли измениться
}

// Связывает три контрола одного цвета: пипетку, список палитры и HEX-поле
function wireColorControl(kind) {
  const colorInput = byId(kind + "Color");
  const hexInput = byId(kind + "Hex");
  const select = byId(kind + "Select");
  const key = kind === "text" ? "textColor" : "bgColor";

  colorInput.addEventListener("input", () => {
    state[key] = colorInput.value.toUpperCase();
    hexInput.value = state[key];
    select.value = state.palette.includes(state[key]) ? state[key] : "custom";
    updateContrast();
  });

  hexInput.addEventListener("change", () => {
    const hex = normalizeHex(hexInput.value);
    if (!hex) {
      hexInput.value = state[key];
      showToast("Не похоже на HEX-код");
      return;
    }
    state[key] = hex;
    colorInput.value = hex;
    hexInput.value = hex;
    select.value = state.palette.includes(hex) ? hex : "custom";
    updateContrast();
  });

  select.addEventListener("change", () => {
    if (select.value === "custom") return;
    state[key] = select.value;
    colorInput.value = select.value;
    hexInput.value = select.value;
    updateContrast();
  });
}

function buildCss() {
  const lines = [":root{"];
  state.palette.forEach((hex, i) => {
    lines.push("  --palette-" + (i + 1) + ": " + hex + ";");
  });
  lines.push("  --text: " + state.textColor + ";");
  lines.push("  --bg: " + state.bgColor + ";");
  lines.push("}");
  return lines.join("\n");
}

function renderCss() {
  const hasPalette = state.palette.length > 0;
  cssCode.hidden = !hasPalette;
  cssEmpty.hidden = hasPalette;
  copyCssBtn.disabled = !hasPalette;
  downloadCssBtn.disabled = !hasPalette;
  if (hasPalette) cssCode.textContent = buildCss();
}

/* ---------- Загрузка файла ---------- */

function setLoading(isLoading) {
  dropzone.hidden = isLoading;
  loadingBox.hidden = !isLoading;
  if (isLoading) previewBox.hidden = true;
}

function resetImage() {
  if (state.imageUrl) {
    URL.revokeObjectURL(state.imageUrl); // освобождаем память
    state.imageUrl = null;
  }
  state.pixels = null;
  state.palette = [];
  previewImg.onload = null;
  previewImg.onerror = null;
  previewImg.removeAttribute("src");
  previewBox.hidden = true;
  loadingBox.hidden = true;
  dropzone.hidden = false;
  renderPalette();
  renderColorSelects();
  renderCss();
}

function handleFile(file) {
  if (!file) return;
  if (file.size === 0) { showToast("Пустой файл"); return; }
  if (file.size > MAX_FILE_SIZE) { showToast("Слишком большой файл"); return; }
  if (file.type && !file.type.startsWith("image/")) {
    showToast("Файл не похож на изображение");
    return;
  }
  if (state.imageUrl) URL.revokeObjectURL(state.imageUrl);
  const url = URL.createObjectURL(file);
  state.imageUrl = url;
  setLoading(true);

  previewImg.onload = () => {
    try {
      state.pixels = collectPixels(drawSmall(previewImg));
      if (state.pixels.length === 0) {
        showToast("В картинке не нашлось цветов");
        resetImage();
        return;
      }
      setLoading(false);
      previewBox.hidden = false;
      rebuildPalette(false);
    } catch (err) {
      showToast("Не получилось прочитать картинку");
      resetImage();
    }
  };
  previewImg.onerror = () => {
    showToast("Файл не похож на изображение");
    resetImage();
  };
  previewImg.src = url;
}

/* ---------- События ---------- */

dropzone.addEventListener("click", () => fileInput.click());
replaceBtn.addEventListener("click", () => fileInput.click());
removeBtn.addEventListener("click", resetImage);

fileInput.addEventListener("change", () => {
  handleFile(fileInput.files[0]);
  fileInput.value = ""; // чтобы можно было выбрать тот же файл ещё раз
});

["dragenter", "dragover"].forEach((ev) => {
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.add("drag");
  });
});
["dragleave", "drop"].forEach((ev) => {
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.remove("drag");
  });
});
dropzone.addEventListener("drop", (e) => {
  const file = e.dataTransfer.files && e.dataTransfer.files[0];
  handleFile(file);
});

// не даём браузеру открыть файл, если промахнулись мимо дропзоны
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => e.preventDefault());

rebuildBtn.addEventListener("click", () => {
  rebuildPalette(true);
  showToast("Палитра пересобрана");
});

copyCssBtn.addEventListener("click", async () => {
  const ok = await copyText(buildCss());
  showToast(ok ? "Скопировано" : "Не удалось скопировать");
});

downloadCssBtn.addEventListener("click", () => {
  const blob = new Blob([buildCss()], { type: "text/css" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "huepick.css";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("Готово — CSS сохранён");
});

/* ---------- Старт ---------- */
wireColorControl("text");
wireColorControl("bg");
renderPalette();
renderColorSelects();
updateContrast();