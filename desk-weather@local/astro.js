// 太陽和月亮的位置，用來算月出月沒、月相、星座和節氣。
// 公式取自 Jean Meeus《Astronomical Algorithms》的簡化版，時間誤差約一兩分鐘
const RAD = Math.PI / 180;
const DAY = 86400000;
const sin = d => Math.sin(d * RAD), cos = d => Math.cos(d * RAD);
const wrap = d => (d % 360 + 360) % 360;

const SIGNS = ["牡羊座", "金牛座", "雙子座", "巨蟹座", "獅子座", "處女座", "天秤座", "天蠍座", "射手座", "摩羯座", "水瓶座", "雙魚座"];
// 從春分（太陽黃經 0°）開始，每 15° 一個
const TERMS = ["春分", "清明", "穀雨", "立夏", "小滿", "芒種", "夏至", "小暑", "大暑", "立秋", "處暑", "白露",
    "秋分", "寒露", "霜降", "立冬", "小雪", "大雪", "冬至", "小寒", "大寒", "立春", "雨水", "驚蟄"];

// 從 2000-01-01 12:00 UTC 起算的天數
const daysOf = ms => ms / DAY + 2440587.5 - 2451545;

function sun(ms) {
    const d = daysOf(ms), t = d / 36525;
    const m = 357.52911 + 35999.05029 * t;
    const center = (1.914602 - 0.004817 * t) * sin(m) + 0.019993 * sin(2 * m) + 0.000289 * sin(3 * m);
    const longitude = wrap(280.46646 + 36000.76983 * t + center - 0.00569 - 0.00478 * sin(125.04 - 1934.136 * t));
    return { longitude, latitude: 0, distance: 0 };
}

// 主要的週期項，經度和距離共用同一組角度
const MOON_LON = [[6.288774, 0, 0, 1, 0], [1.274027, 2, 0, -1, 0], [0.658314, 2, 0, 0, 0], [0.213618, 0, 0, 2, 0],
    [-0.185116, 0, 1, 0, 0], [-0.114332, 0, 0, 0, 2], [0.058793, 2, 0, -2, 0], [0.057066, 2, -1, -1, 0],
    [0.053322, 2, 0, 1, 0], [0.045758, 2, -1, 0, 0], [-0.040923, 0, 1, -1, 0], [-0.034720, 1, 0, 0, 0],
    [-0.030383, 0, 1, 1, 0], [0.015327, 2, 0, 0, -2], [-0.012528, 0, 0, 1, 2], [0.010980, 0, 0, 1, -2],
    [0.010675, 4, 0, -1, 0], [0.010034, 0, 0, 3, 0], [0.008548, 4, 0, -2, 0], [-0.007888, 2, 1, -1, 0],
    [-0.006766, 2, 1, 0, 0], [-0.005163, 1, 0, -1, 0], [0.004987, 1, 1, 0, 0], [0.004036, 2, -1, 1, 0]];
const MOON_DIST = [[-20905.355, 0, 0, 1, 0], [-3699.111, 2, 0, -1, 0], [-2955.968, 2, 0, 0, 0], [-569.925, 0, 0, 2, 0],
    [48.888, 0, 1, 0, 0], [-3.149, 0, 0, 0, 2], [246.158, 2, 0, -2, 0], [-152.138, 2, -1, -1, 0],
    [-170.733, 2, 0, 1, 0], [-204.586, 2, -1, 0, 0], [-129.620, 0, 1, -1, 0], [108.743, 1, 0, 0, 0],
    [104.755, 0, 1, 1, 0], [10.321, 2, 0, 0, -2], [79.661, 0, 0, 1, -2], [-34.782, 4, 0, -1, 0]];
const MOON_LAT = [[5.128122, 0, 0, 0, 1], [0.280602, 0, 0, 1, 1], [0.277693, 0, 0, 1, -1], [0.173237, 2, 0, 0, -1],
    [0.055413, 2, 0, -1, 1], [0.046271, 2, 0, -1, -1], [0.032573, 2, 0, 0, 1], [0.017198, 0, 0, 2, 1],
    [0.009266, 2, 0, 1, -1], [0.008822, 0, 0, 2, -1]];

function moon(ms) {
    const t = daysOf(ms) / 36525;
    const args = [297.8501921 + 445267.1114034 * t, 357.5291092 + 35999.0502909 * t,
        134.9633964 + 477198.8675055 * t, 93.2720950 + 483202.0175233 * t];
    const sum = (terms, fn) => terms.reduce((total, [k, ...n]) => total + k * fn(n.reduce((a, c, i) => a + c * args[i], 0)), 0);
    return {
        longitude: wrap(218.3164477 + 481267.88123421 * t + sum(MOON_LON, sin)),
        latitude: sum(MOON_LAT, sin),
        distance: 385000.56 + sum(MOON_DIST, cos),
    };
}

// 某個時間、某個地方看到的高度（度）
function altitude(body, ms, latitude, longitude) {
    const d = daysOf(ms), t = d / 36525, { longitude: l, latitude: b } = body(ms);
    const tilt = 23.439291 - 0.0130042 * t;
    const ra = Math.atan2(sin(l) * cos(tilt) - Math.tan(b * RAD) * sin(tilt), cos(l)) / RAD;
    const dec = Math.asin(sin(b) * cos(tilt) + cos(b) * sin(tilt) * sin(l)) / RAD;
    const hour = 280.46061837 + 360.98564736629 * d + 0.000387933 * t * t + longitude - ra;
    return Math.asin(sin(latitude) * sin(dec) + cos(latitude) * cos(dec) * cos(hour)) / RAD;
}

// 從 start 起 24 小時內，第一次升起和落下的時間（毫秒），沒有就是 null
function riseSet(body, start, latitude, longitude) {
    // 地平線上的高度：太陽要扣掉大氣折射和半徑；月亮很近，還要加上視差
    const horizon = ms => body === sun ? -0.8333 : 0.7275 * Math.asin(6378.14 / moon(ms).distance) / RAD - 0.5667;
    const height = ms => altitude(body, ms, latitude, longitude) - horizon(ms);
    const result = { rise: null, set: null }, step = 10 * 60000;
    let before = height(start);
    for (let ms = start + step; ms <= start + DAY; ms += step) {
        const after = height(ms);
        const kind = before < 0 && after >= 0 ? "rise" : before >= 0 && after < 0 ? "set" : null;
        if (kind && result[kind] === null) {
            let [a, b] = [ms - step, ms];
            for (let i = 0; i < 12; i++) {
                const middle = (a + b) / 2;
                if ((height(middle) < 0) === (kind === "rise")) a = middle;
                else b = middle;
            }
            result[kind] = Math.round((a + b) / 2);
        }
        before = after;
    }
    return result;
}

// 月相。angle 是月亮比太陽多走的黃經（0 新月、180 滿月），lit 是被照亮的比例
function moonPhase(ms) {
    const s = sun(ms), m = moon(ms), angle = wrap(m.longitude - s.longitude);
    const elongation = Math.acos(cos(m.latitude) * cos(m.longitude - s.longitude)) / RAD;
    const lit = (1 + cos(180 - elongation)) / 2;
    const names = [[7, "新月"], [83, "眉月"], [97, "上弦月"], [173, "盈凸月"], [187, "滿月"], [263, "虧凸月"], [277, "下弦月"], [353, "殘月"], [360, "新月"]];
    return { angle, lit, name: names.find(([limit]) => angle < limit)[1], age: angle / 360 * 29.530589 };
}

const sunSign = ms => SIGNS[Math.floor(sun(ms).longitude / 30)];
const moonSign = ms => SIGNS[Math.floor(moon(ms).longitude / 30)];

// 從 start 那天起，下一個節氣是哪天：{name, days}，days 是第幾天後（0 是當天）
function nextTerm(start) {
    for (let i = 0; i < 20; i++) {
        const a = sun(start + i * DAY).longitude, b = sun(start + (i + 1) * DAY).longitude;
        const index = Math.floor(b / 15);
        if (Math.floor(a / 15) !== index) return { name: TERMS[index], days: i };
    }
    return null;
}

module.exports = { riseSet, sun, moon, moonPhase, sunSign, moonSign, nextTerm, DAY };
