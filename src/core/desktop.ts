/** Gemeinsam für Worker und App: geprüfte Ausführungsumgebungen für Desktop-Steuerung (ehrlich gekennzeichnet). */
/** Kostenlose bzw. dauerhaft nutzbare Ausführungsumgebungen – Stand der Prüfung, ehrlich gekennzeichnet. */
export const DESKTOP_ENVIRONMENTS = [
  { id: 'github-actions', name: 'GitHub Actions (Ubuntu)', cost: 'kostenlos (öffentlich unbegrenzt, privat 2 000 min/Monat)', persistent: false, gpu: false, desktop: 'virtuell (Xvfb), je Lauf neu', notes: 'Bereits eingerichtet. Max. 6 h je Lauf, keine GPU – Blender rendert auf der CPU.' },
  { id: 'codespaces', name: 'GitHub Codespaces', cost: 'kostenloses Kontingent (Stundenbegrenzung je Monat)', persistent: true, gpu: false, desktop: 'virtuell möglich', notes: 'Nicht dauerhaft laufend; schaltet sich bei Inaktivität ab.' },
  { id: 'hf-spaces', name: 'Hugging Face Spaces (Docker, CPU)', cost: 'kostenlos (CPU-Basis)', persistent: true, gpu: false, desktop: 'virtuell (Xvfb im Container)', notes: 'Schläft bei Inaktivität; Ressourcen begrenzt. Docker-Worker von Agentix nutzbar.' },
  { id: 'oracle-free', name: 'Oracle Cloud Always Free (ARM)', cost: 'kostenlos, aber Kreditkarte zur Verifizierung nötig', persistent: true, gpu: false, desktop: 'virtuell oder echter Desktop', notes: 'Wegen Kreditkartenpflicht nicht automatisch empfohlen – nur mit deiner ausdrücklichen Entscheidung.' },
  { id: 'gpu', name: 'GPU-Maschinen (Unreal Engine, GPU-Rendering)', cost: 'UNKNOWN – kein dauerhaft kostenloses Angebot bekannt', persistent: false, gpu: true, desktop: '–', notes: 'Unreal Engine braucht ~100 GB und meist eine GPU; auf kostenlosen Runnern nicht realistisch.' },
] as const;
