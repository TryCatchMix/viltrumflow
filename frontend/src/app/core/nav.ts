/** Menú de la aplicación. Lo comparten la barra lateral y el buscador rápido: una pantalla nueva aparece en los dos. */
export interface NavLink {
  path: string;
  icon: string;
  label: string;
  /** Qué hay dentro: se muestra en el buscador y sirve para encontrarla con otras palabras. */
  hint: string;
}
export interface NavSection { id: string; label: string; links: NavLink[]; }

export const HOME: NavLink = { path: '/dashboard', icon: 'home', label: 'Inicio', hint: 'resumen y gráficos' };
export const TRASH: NavLink = { path: '/trash', icon: 'trash', label: 'Papelera', hint: 'recuperar lo eliminado' };
export const SETTINGS: NavLink = { path: '/settings', icon: 'settings', label: 'Ajustes', hint: 'cuenta, avisos, Google' };

export const SECTIONS: NavSection[] = [
  {
    id: 'day', label: 'Mi día', links: [
      { path: '/today', icon: 'sun', label: 'Hoy', hint: 'rutinas y tareas del día' },
      { path: '/plan', icon: 'pin', label: 'Plan del día', hint: 'prioridades y cierre' },
      { path: '/calendar', icon: 'calendar', label: 'Calendario', hint: 'agenda y Google Calendar' },
      { path: '/focus', icon: 'target', label: 'Enfoque', hint: 'Pomodoro y concentración' },
      { path: '/journal', icon: 'smile', label: 'Diario', hint: 'ánimo y energía' },
    ],
  },
  {
    id: 'organize', label: 'Organizar', links: [
      { path: '/tasks', icon: 'check', label: 'Tareas', hint: 'pendientes y casillas de notas' },
      { path: '/kanban', icon: 'board', label: 'Tablero', hint: 'kanban por estados' },
      { path: '/projects', icon: 'folder', label: 'Proyectos', hint: 'plantillas y compartidos' },
      { path: '/lists', icon: 'list', label: 'Listas', hint: 'compra, maleta y otras' },
      { path: '/notes', icon: 'note', label: 'Notas', hint: 'Markdown enlazado' },
      { path: '/graph', icon: 'graph', label: 'Grafo', hint: 'enlaces entre notas' },
    ],
  },
  {
    id: 'progress', label: 'Progreso', links: [
      { path: '/goals', icon: 'mountain', label: 'Objetivos', hint: 'metas a largo plazo' },
      { path: '/missions', icon: 'flag', label: 'Misiones', hint: 'retos, monedas y recompensas' },
      { path: '/shop', icon: 'gift', label: 'Tienda', hint: 'temas de color, insignias y marcos con monedas' },
      { path: '/progress', icon: 'shield', label: 'Nivel y logros', hint: 'progreso, experiencia y rangos' },
      { path: '/time', icon: 'clock', label: 'Informe de tiempo', hint: 'horas por proyecto, etiqueta y tarea' },
      { path: '/review', icon: 'history', label: 'Revisión semanal', hint: 'balance y metas de la semana' },
    ],
  },
  {
    id: 'personal', label: 'Personal', links: [
      { path: '/expenses', icon: 'wallet', label: 'Gastos', hint: 'dinero, suscripciones y recibos' },
      { path: '/contacts', icon: 'users', label: 'Contactos', hint: 'cumpleaños, regalos y personas' },
    ],
  },
];

/** Sin mayúsculas ni tildes, para que «revision» encuentre «Revisión». */
export const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
