// Puts the installation's name, logo and colour on the sign-in pages. The values are public: the app's
// own sign-in page reads the same address. Whatever goes wrong here, the form itself is never touched.
(function () {
  var KEY = 'openclm-brand';
  var root = document.documentElement;
  var meta = document.querySelector('meta[name="openclm-api"]');
  if (!meta || !window.fetch) return;

  var realmName = null;
  var brand = read();
  if (brand) paint(brand); else root.classList.add('brand-pending');
  // Show the realm's name if the app does not answer quickly.
  var timer = setTimeout(function () { root.classList.remove('brand-pending'); }, 1500);

  fetch(meta.content.replace(/\/$/, '') + '/public/installation', { credentials: 'omit' })
    .then(function (response) { if (!response.ok) throw new Error(String(response.status)); return response.json(); })
    .then(function (fresh) { brand = pick(fresh); store(brand); paint(brand); })
    .catch(function () { /* The last known brand, or the realm's name, stays. */ })
    .then(function () { clearTimeout(timer); root.classList.remove('brand-pending'); });
  document.addEventListener('DOMContentLoaded', function () { if (brand) paint(brand); });

  function image(value) { return typeof value === 'string' && /^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(value) ? value : null; }
  function pick(value) {
    if (!value || typeof value.productName !== 'string' || !value.productName) throw new Error('Not a brand.');
    return {
      productName: value.productName, logoDataUrl: image(value.logoDataUrl), iconDataUrl: image(value.iconDataUrl),
      accentColor: /^#[0-9a-f]{6}$/i.test(value.accentColor) ? value.accentColor : null,
    };
  }
  function read() { try { return pick(JSON.parse(localStorage.getItem(KEY))); } catch (error) { return null; } }
  function store(value) { try { localStorage.setItem(KEY, JSON.stringify(value)); } catch (error) { /* Private window or full. */ } }

  function luminance(rgb) {
    var part = rgb.map(function (value) {
      value /= 255;
      return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * part[0] + 0.7152 * part[1] + 0.0722 * part[2];
  }
  /** The rule of apps/api/src/brand-logo.ts: how much of a transparent logo is lost on each background. */
  function plate(logo) {
    try {
      var canvas = document.createElement('canvas');
      canvas.width = 120; canvas.height = 40;
      var context = canvas.getContext('2d');
      var scale = Math.min(120 / (logo.naturalWidth || 120), 40 / (logo.naturalHeight || 40));
      var width = Math.round((logo.naturalWidth || 120) * scale), height = Math.round((logo.naturalHeight || 40) * scale);
      context.drawImage(logo, 0, 0, width, height);
      var data = context.getImageData(0, 0, width, height).data, seen = 0, dark = 0, light = 0, clear = 0;
      for (var at = 0; at < data.length; at += 4) {
        if (data[at + 3] < 128) { clear++; continue; }
        var value = luminance([data[at], data[at + 1], data[at + 2]]); seen++;
        if ((value + 0.05) / 0.053 < 1.8) dark++;
        if (1.05 / (value + 0.05) < 1.5) light++;
      }
      if (clear * 40 < data.length) return; // It brings its own background.
      if (dark / seen > 0.15 && light < dark) logo.classList.add('plate-on-dark');
      if (light / seen > 0.15 && dark < light) logo.classList.add('plate-on-light');
    } catch (error) { /* Shown as it is. */ }
  }

  /** Black or white, whichever is easier to read on the colour. White wins while it is readable, as in the app. */
  function textOn(color) {
    var value = luminance([1, 3, 5].map(function (at) { return parseInt(color.slice(at, at + 2), 16); }));
    return 1.05 / (value + 0.05) >= 3 ? '#ffffff' : '#0a0a0a';
  }

  function paint(value) {
    if (value.accentColor) {
      root.style.setProperty('--brand-accent', value.accentColor);
      root.style.setProperty('--brand-on-accent', textOn(value.accentColor));
    }
    var link = document.querySelector('link[rel~="icon"]');
    var tabIcon = function (icon) { if (link) { link.removeAttribute('type'); link.href = icon; } };
    if (value.iconDataUrl) tabIcon(value.iconDataUrl);
    else if (value.logoDataUrl) {
      // A wide logo is unreadable in a browser tab: use it only when it is about square, otherwise show no icon.
      var shape = new Image();
      shape.onload = function () { var ratio = shape.naturalWidth / shape.naturalHeight; tabIcon(ratio >= 2 / 3 && ratio <= 3 / 2 ? value.logoDataUrl : 'data:,'); };
      shape.src = value.logoDataUrl;
    }

    var header = document.getElementById('kc-header-wrapper');
    if (!header) return;
    if (realmName === null) realmName = header.textContent.trim();
    if (realmName && document.title.indexOf(realmName) !== -1) document.title = document.title.replace(realmName, function () { return value.productName; });
    realmName = value.productName;
    header.textContent = '';
    var source = value.logoDataUrl || value.iconDataUrl;
    if (source) {
      var logo = document.createElement('img');
      logo.onload = function () { plate(logo); };
      logo.src = source; logo.alt = value.logoDataUrl ? value.productName : '';
      logo.className = value.logoDataUrl ? 'brand-lockup' : 'brand-symbol';
      header.appendChild(logo);
    }
    if (!value.logoDataUrl) {
      var name = document.createElement('span');
      name.textContent = value.productName;
      header.appendChild(name);
    }
  }
})();
