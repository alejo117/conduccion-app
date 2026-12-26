// Misma logica de analizar.py, para poder comparar la app con phyphox.
// Valores PROVISIONALES: hay que justificarlos con fuentes y con las pruebas.
const LIMITES = {
  acel: 3.0,        // m/s^2, desde aqui la maniobra es dura: se muestra, pero no baja puntos
  brusco: 4.0,      // m/s^2, desde aqui es brusca y baja puntos
  giro: 0.2,        // rad/s, desde aqui se considera que esta girando
  anguloMin: 30,    // grados, giro minimo para contarlo
  anguloCurva: 8,   // grados que debe girar en un movimiento brusco para ser curva
  duracionMin: 0.1, // s, un pico mas corto que esto se toma como ruido
  separacion: 0.5,  // s, giros mas cercanos que esto son uno solo
  suavizado: 0.5,   // s, se promedia la aceleracion para quitar la vibracion de la via
  separacionBrusco: 1.5, // s, movimientos bruscos mas cercanos que esto son uno solo
  margenCurva: 0.5, // s antes y despues del movimiento en que tambien se mide el giro
  hueco: 1,         // s sin lecturas, desde aqui se toma como datos perdidos
  velMovimiento: 3 / 3.6, // m/s, por debajo se toma como quieto (ruido del GPS)
  margenQuieto: 2,  // s antes y despues de la maniobra en que se mira si el vehiculo andaba
  puntosPorEvento: 5,
  minutosBase: 10,  // los puntos se restan por cada 10 minutos en movimiento
};

// Lo que cambia segun el vehiculo. Tambien PROVISIONAL.
// acel y brusco: limites de maniobra dura y brusca (iguales = solo hay bruscas); seco y mojado: desaceleracion al frenar (m/s^2);
// velMin, vel y velMax: rango de la calculadora de frenado (km/h);
// tope y paso: escala del velocimetro (km/h).
const VEHICULOS = {
  carro: { nombre: "el carro", acel: 3.0, brusco: 4.0, seco: 7, mojado: 4, velMin: 10, vel: 60, velMax: 120, tope: 160, paso: 20 },
  moto: { nombre: "la moto", acel: 3.0, brusco: 3.0, seco: 6, mojado: 3.5, velMin: 10, vel: 60, velMax: 120, tope: 140, paso: 20 },
  bici: { nombre: "la bici", acel: 2.5, brusco: 2.5, seco: 4, mojado: 2, velMin: 5, vel: 20, velMax: 50, tope: 60, paso: 10 },
};

const punto = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norma = (a) => Math.sqrt(punto(a, a));

// Parte horizontal de la aceleracion: se le quita lo que va hacia arriba o abajo.
function horizontal(lineal, arriba) {
  const v = punto(lineal, arriba);
  return norma(lineal.map((c, i) => c - v * arriba[i]));
}

// Aceleracion lineal promediada en una ventana de tiempo centrada en cada muestra.
// Una maniobra empuja hacia el mismo lado y se conserva; la vibracion va y viene,
// y se cancela. La ventana no cruza los huecos sin datos.
function suavizar(muestras, lim = LIMITES) {
  const n = muestras.length, medio = lim.suavizado / 2;
  const suma = [[0, 0, 0]];
  for (const m of muestras) suma.push(suma[suma.length - 1].map((c, i) => c + m.lineal[i]));
  let a = 0, b = 0;
  return muestras.map((m, i) => {
    if (i > 0 && m.t - muestras[i - 1].t > lim.hueco) a = i;
    while (m.t - muestras[a].t > medio) a++;
    b = Math.max(b, i + 1);
    while (b < n && muestras[b].t - m.t <= medio && muestras[b].t - muestras[b - 1].t <= lim.hueco) b++;
    return suma[b].map((c, k) => (c - suma[a][k]) / (b - a));
  });
}

// Direccion "arriba" en cada muestra: gravedad = total - lineal, promediada.
function direccionArriba(muestras) {
  const n = muestras.length, medio = 7;
  const suma = [[0, 0, 0]];
  for (const m of muestras) {
    const s = suma[suma.length - 1];
    suma.push(s.map((c, i) => c + m.total[i] - m.lineal[i]));
  }
  return muestras.map((_, i) => {
    const a = Math.max(0, i - medio), b = Math.min(n, i + medio + 1);
    const g = suma[b].map((c, k) => (c - suma[a][k]) / (b - a));
    const largo = norma(g) || 1;
    return g.map((c) => c / largo);
  });
}

// Une instantes cercanos en eventos [inicio, fin], como indices de muestra.
function agrupar(muestras, cumple, separacion) {
  const eventos = [];
  muestras.forEach((m, i) => {
    if (!cumple(i)) return;
    const ultimo = eventos[eventos.length - 1];
    if (ultimo && m.t - muestras[ultimo[1]].t <= separacion) ultimo[1] = i;
    else eventos.push([i, i]);
  });
  return eventos;
}

// Lectura de velocidad (m/s) mas cercana al instante t, maximo a 2 s.
function velocidadEn(velocidades, t) {
  let mejor = null;
  for (const v of velocidades) {
    const d = Math.abs(v.t - t);
    if (d <= 2 && (!mejor || d < Math.abs(mejor.t - t))) mejor = v;
  }
  return mejor && mejor.v;
}

// Si el vehiculo andaba durante la maniobra: mira la ultima velocidad conocida
// antes de ella y las lecturas cercanas. Sin GPS no se sabe, y se toma que si.
function andaba(velocidades, inicio, fin, lim) {
  if (!velocidades.length) return true;
  let previa = 0, mayor = 0;
  for (const { t, v } of velocidades) {
    if (t < inicio - lim.margenQuieto) previa = v;
    else if (t <= fin + lim.margenQuieto) mayor = Math.max(mayor, v);
  }
  return Math.max(previa, mayor) >= lim.velMovimiento;
}

// muestras: [{t (s), lineal: [x,y,z], total: [x,y,z], giro: [x,y,z] (rad/s)}]
// velocidades: [{t (s), v (m/s)}] del GPS
// fin: instante en que se termino el viaje, por si los ultimos segundos se perdieron
function analizar(muestras, velocidades = [], lim = LIMITES, fin = 0) {
  const arriba = direccionArriba(muestras);
  const suave = suavizar(muestras, lim);
  const h = suave.map((lineal, i) => horizontal(lineal, arriba[i]));
  const w = muestras.map((m, i) => punto(m.giro, arriba[i]));
  const t = (i) => muestras[i].t;
  // Tiempo desde la lectura anterior. Un hueco sin datos no se integra.
  const paso = (i) => {
    const dt = i > 0 ? t(i) - t(i - 1) : 0;
    return dt > lim.hueco ? 0 : dt;
  };

  const maniobras = agrupar(muestras, (i) => h[i] > lim.acel, lim.separacionBrusco)
    .filter(([a, b]) => t(b) - t(a) >= lim.duracionMin && andaba(velocidades, t(a), t(b), lim))
    .map(([a, b]) => {
      let pico = 0, angulo = 0;
      for (let i = a; i <= b; i++) pico = Math.max(pico, h[i]);
      let c = a, d = b;
      while (c > 0 && t(a) - t(c - 1) <= lim.margenCurva) c--;
      while (d < muestras.length - 1 && t(d + 1) - t(b) <= lim.margenCurva) d++;
      for (let i = c; i <= d; i++) angulo += w[i] * paso(i) * 180 / Math.PI;
      // El sensor no sabe donde es "adelante": se distingue con giro y GPS.
      let tipo = "sin clasificar";
      const antes = velocidadEn(velocidades, t(a) - 1);
      const despues = velocidadEn(velocidades, t(b) + 1);
      if (Math.abs(angulo) >= lim.anguloCurva) tipo = "curva";
      else if (antes !== null && despues !== null && Math.abs(despues - antes) > 1)
        tipo = despues < antes ? "frenada" : "acelerada";
      return { inicio: t(a), fin: t(b), pico, tipo };
    });
  const bruscos = maniobras.filter((m) => m.pico > lim.brusco);
  const duras = maniobras.filter((m) => m.pico <= lim.brusco);

  const giros = [];
  for (const s of [1, -1]) {
    for (const [a, b] of agrupar(muestras, (i) => s * w[i] > lim.giro, lim.separacion)) {
      let angulo = 0;
      for (let i = a; i <= b; i++) angulo += w[i] * paso(i);
      angulo *= 180 / Math.PI;
      if (s * angulo >= lim.anguloMin) giros.push({ inicio: t(a), fin: t(b), angulo });
    }
  }
  giros.sort((x, y) => x.inicio - y.inicio);

  const ultima = muestras.length ? t(muestras.length - 1) : 0;
  const final = fin - ultima > lim.hueco ? fin : ultima;
  const duracion = muestras.length ? final - t(0) : 0;
  // Grabado: con lecturas. Movimiento: grabado y con el vehiculo andando.
  let grabado = 0, movimiento = 0, k = -1;
  muestras.forEach((m, i) => {
    while (k + 1 < velocidades.length && velocidades[k + 1].t <= m.t) k++;
    grabado += paso(i);
    if (k >= 0 && velocidades[k].v >= lim.velMovimiento) movimiento += paso(i);
  });
  if (!velocidades.length) movimiento = grabado; // sin GPS no se sabe si estuvo quieto
  const perdido = duracion - grabado;
  const factor = lim.minutosBase / Math.max(movimiento / 60, lim.minutosBase);
  const puntaje = Math.max(0, Math.round(100 - lim.puntosPorEvento * bruscos.length * factor));
  return { duracion, perdido, movimiento, bruscos, duras, giros, puntaje };
}

// MRUA hasta detenerse: t = v/a, d = v^2/(2a)
function frenado(kmh, desaceleracion) {
  const v = kmh / 3.6;
  return { tiempo: v / desaceleracion, distancia: (v * v) / (2 * desaceleracion) };
}

if (typeof module !== "undefined") module.exports = { analizar, frenado, LIMITES, VEHICULOS };
