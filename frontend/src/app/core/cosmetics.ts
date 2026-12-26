/** Aspecto de los artículos de la tienda. El catálogo (nombres y precios) lo da el servidor, con los mismos ids. */

/** Color principal para la muestra: [claro, oscuro]. El tema completo está en styles.scss. */
export const SKINS: Record<string, [string, string]> = {
  'skin-esmeralda': ['#0b7a52', '#3cc592'], 'skin-oceano': ['#1767b5', '#57a9f2'], 'skin-turquesa': ['#0b7480', '#45c1cc'],
  'skin-cerezo': ['#b32d78', '#ef7fb8'], 'skin-cobre': ['#a5501c', '#e8935a'], 'skin-grafito': ['#4b4b57', '#c6c6d0'],
};
export const DEFAULT_SKIN: [string, string] = ['#6a4ae0', '#8b6cff'];

/** Emblemas: trazos de 24×24, con relleno par-impar (lo que se cruza queda hueco). */
export const EMBLEMS: Record<string, string> = {
  'emblem-estrella': 'M12 2.5l2.9 6.2 6.8.8-5 4.6 1.3 6.7L12 17.4l-6 3.4 1.3-6.7-5-4.6 6.8-.8z',
  'emblem-luna': 'M20.5 14.6A8.8 8.8 0 1 1 9.6 3.5a7.2 7.2 0 0 0 10.9 11.1z',
  'emblem-rayo': 'M13.8 1.8 4.8 13.4h5.7l-1.2 8.8 9.9-12.4h-6z',
  'emblem-llama': 'M12.6 1.8c.6 4 5.9 6.2 5.9 12a6.5 6.5 0 0 1-13 .2c0-3.2 1.9-4.7 2.6-7.2 1.2.8 1.9 1.9 2.1 3.2 1.7-2 2.5-4.9 2.4-8.2z',
  'emblem-planeta': 'M12 6.3a5.7 5.7 0 1 0 0 11.4 5.7 5.7 0 0 0 0-11.4zM1.66 15.76A11 4 -20 1 0 22.34 8.24 11 4 -20 1 0 1.66 15.76zM3.54 15.08A9 2.4 -20 1 1 20.46 8.92 9 2.4 -20 1 1 3.54 15.08z',
  'emblem-diamante': 'M7 3.5h10l1.2 1.7H5.8zM4.9 6.7h3.5l2.5 12.7L1.9 10.2zM10 6.7h4L12 19zM15.6 6.7h3.5l3 3.5-9 9.2z',
  'emblem-corona': 'M2.5 7.5 7.3 11 12 4l4.7 7 4.8-3.5-2 9.5h-15zM4.5 18.5h15v2.2h-15z',
};

/** Marcos: fondo del anillo que rodea al avatar. */
export const FRAMES: Record<string, string> = {
  'frame-bronce': 'linear-gradient(135deg, #d79a63, #8a5328 55%, #c98a52)',
  'frame-plata': 'linear-gradient(135deg, #dfe3e8, #8b929c 50%, #c9ced6)',
  'frame-brasas': 'conic-gradient(#ffb347, #e2502b, #7d1f16, #e2502b, #ffb347)',
  'frame-oro': 'linear-gradient(135deg, #ffe28a, #c8901a 50%, #f5cd5b)',
  'frame-aurora': 'conic-gradient(#45c1cc, #57a9f2, #a27bff, #ef7fb8, #f5cd5b, #3cc592, #45c1cc)',
};
