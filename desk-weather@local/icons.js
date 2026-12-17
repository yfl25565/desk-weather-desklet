// 天氣圖示，直接畫出來，放多大都清楚
const SUN = [0.98, 0.72, 0.15], MOON = [0.80, 0.83, 0.93], CLOUD = [0.80, 0.82, 0.85], DARK = [0.56, 0.59, 0.64];
const RAIN = [0.30, 0.60, 0.96], SNOW = [0.93, 0.96, 1];

function sun(cr, x, y, r) {
    cr.setSourceRGB(...SUN);
    cr.arc(x, y, r, 0, 2 * Math.PI);
    cr.fill();
    cr.setLineWidth(r * 0.28);
    for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4;
        cr.moveTo(x + Math.cos(a) * r * 1.4, y + Math.sin(a) * r * 1.4);
        cr.lineTo(x + Math.cos(a) * r * 1.8, y + Math.sin(a) * r * 1.8);
        cr.stroke();
    }
}

// 兩個圓弧圍成的彎月
function moon(cr, x, y, r) {
    cr.setSourceRGB(...MOON);
    cr.newSubPath();
    cr.arc(x, y, r, 0.05 * Math.PI, 1.45 * Math.PI);
    const [ax, ay] = [x + r * Math.cos(0.05 * Math.PI), y + r * Math.sin(0.05 * Math.PI)];
    const [bx, by] = [x + r * Math.cos(1.45 * Math.PI), y + r * Math.sin(1.45 * Math.PI)];
    cr.curveTo(bx - r * 0.15, by + r * 0.75, ax - r * 0.75, ay + r * 0.15, ax, ay);
    cr.fill();
}

// 寬約 w、底邊在 y 的雲
function cloud(cr, x, y, w, color) {
    cr.setSourceRGB(...color);
    const r = w * 0.18;
    for (const [cx, cy, radius] of [[r, r, r], [w * 0.42, w * 0.30, w * 0.24], [w * 0.70, w * 0.22, w * 0.19], [w - r, r, r]]) {
        cr.arc(x + cx, y - cy, radius, 0, 2 * Math.PI);
        cr.fill();
    }
    cr.rectangle(x + r, y - 2 * r, w - 2 * r, 2 * r);
    cr.fill();
}

function drops(cr, columns, length, width) {
    cr.setSourceRGB(...RAIN);
    cr.setLineWidth(width);
    columns.forEach((x, i) => {
        const y = 72 + (i % 2) * 7;
        cr.moveTo(x, y);
        cr.lineTo(x - length * 0.35, y + length);
        cr.stroke();
    });
}

function flakes(cr, points) {
    cr.setSourceRGB(...SNOW);
    for (const [x, y] of points) {
        cr.arc(x, y, 4.5, 0, 2 * Math.PI);
        cr.fill();
    }
}

function draw(cr, size, kind, night) {
    const light = night ? moon : sun;
    cr.save();
    cr.scale(size / 100, size / 100);
    cr.setLineCap(1);       // 圓頭
    cr.setLineJoin(1);
    if (kind === "drop") {
        cr.setSourceRGB(...RAIN);
        cr.moveTo(42, 12);
        cr.curveTo(50, 32, 70, 46, 70, 64);
        cr.arc(42, 64, 28, 0, Math.PI);
        cr.curveTo(14, 46, 34, 32, 42, 12);
        cr.fill();
    } else if (kind === "clear") {
        light(cr, 50, 50, night ? 34 : 25);
    } else if (kind === "partly") {
        light(cr, night ? 64 : 63, 36, night ? 25 : 18);
        cloud(cr, 8, 82, 68, CLOUD);
    } else if (kind === "cloudy") {
        cloud(cr, 36, 58, 58, DARK);
        cloud(cr, 6, 80, 72, CLOUD);
    } else if (kind === "fog") {
        cloud(cr, 14, 56, 72, CLOUD);
        cr.setSourceRGB(...DARK);
        cr.setLineWidth(6);
        for (const [x1, x2, y] of [[14, 86, 68], [24, 76, 80], [34, 66, 92]]) {
            cr.moveTo(x1, y);
            cr.lineTo(x2, y);
            cr.stroke();
        }
    } else if (kind === "thunder") {
        cloud(cr, 10, 62, 80, DARK);
        drops(cr, [28, 80], 14, 6);
        cr.setSourceRGB(...SUN);
        cr.moveTo(56, 52);
        for (const [x, y] of [[40, 76], [51, 76], [45, 97], [67, 69], [55, 69], [63, 52]]) cr.lineTo(x, y);
        cr.closePath();
        cr.fill();
    } else {
        cloud(cr, 10, 62, 80, kind === "rain" ? DARK : CLOUD);
        if (kind === "drizzle") drops(cr, [38, 66], 13, 6);
        if (kind === "rain") drops(cr, [26, 42, 58, 74], 17, 6);
        if (kind === "sleet") drops(cr, [34, 70], 15, 6);
        if (kind === "sleet") flakes(cr, [[51, 84]]);
        if (kind === "snow") flakes(cr, [[28, 76], [50, 76], [72, 76], [39, 91], [61, 91]]);
    }
    cr.restore();
}

module.exports = { draw };
