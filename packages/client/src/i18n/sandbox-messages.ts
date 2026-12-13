/** Sandboxes card (Test Lab page, docs/sandbox.md), one entry per locale. */
export const sandboxMessages = {
  "en": {
    "sandbox": {
      "title": "Sandboxes",
      "intro": "Throwaway Linux containers that agents make to try things in a clean place: installs, other distros, untrusted code. Each is removed when its time is up.",
      "empty": "No sandboxes right now. Agents make one with the sandbox tool when a clean or different system helps.",
      "expires": "removed at {time}",
      "internet": "internet",
      "offline": "no network",
      "remove": "Remove",
      "removeConfirm": "Remove this sandbox and everything in it?",
      "loadFailed": "Sandboxes could not load: {error}. Check that Docker is reachable, then press Refresh.",
      "refresh": "Refresh",
      "removed": "Sandbox removed",
      "removeFailed": "Could not remove the sandbox: {error}",
      "net": {
        "title": "Internet for sandboxes",
        "intro": "Sandboxes with internet can't reach your LAN or the internet directly. Their only way out is Studio's proxy, which checks each site and logs every call.",
        "mode": "Which sites",
        "allowlist": "Only the allowed sites",
        "blocklist": "Any site except the blocked ones",
        "log": "Any public site (log only)",
        "allow": "Allowed sites, one per line. Each covers its subdomains.",
        "block": "Blocked sites, one per line",
        "save": "Save rules",
        "saved": "Rules saved. Running sandboxes use them now.",
        "saveFailed": "Could not save the rules: {error}",
        "calls": "Recent calls",
        "onlyBlocked": "Only refused calls",
        "noCalls": "No calls yet.",
        "allowed": "allowed",
        "refused": "refused",
        "lanNote": "Your LAN and other private addresses are always refused, even in log-only mode.",
        "loadFailed": "Could not load the calls: {error}. Check that Docker is reachable.",
        "reset": "Use the default lists"
      },
      "extraSites": "Also allowed for this sandbox: {hosts}",
      "hostDown": "{host} isn't answering: {error}",
      "lent": "lent to a paired Studio",
      "where": {
        "title": "Where new sandboxes go",
        "label": "Where",
        "here": "This Studio",
        "auto": "Here, or a paired Studio when full",
        "on": "on {host}",
        "workshop": "On Workshop (network off unless turned on)",
        "saved": "Saved. New sandboxes go there unless an agent says otherwise."
      },
      "network": {
        "label": "Network",
        "none": "No network",
        "internet": "Internet through Studio's proxy",
        "workshop": "Network on (no proxy: reaches your LAN)",
        "workshopNote": "On Workshop the network is off unless you turn it on for a profile, and Workshop's limits for Studio must allow it (network=on in WORKSHOP_LIMITS_HERMES). Workshop has no proxy, so a sandbox with the network on there can reach your LAN."
      },
      "kind": {
        "label": "Kind",
        "container": "Container",
        "vm": "MicroVM (sbx)",
        "vmMissing": "MicroVMs aren't available here: {reason}"
      },
      "agents": {
        "title": "Agents work in a sandbox",
        "intro": "When this is on for a Hermes profile, every command its model runs (terminal, code, file tools) runs in a throwaway sandbox instead of on this machine. Studio skips Hermes's command prompts there, so auto and yolo runs stay safe: the sandbox is the limit.",
        "toggle": "Work in a sandbox for {profile}",
        "inSandbox": "in a sandbox",
        "onHost": "on the host ({backend})",
        "on": "{profile} now works in a sandbox. Chats that are open keep their old terminal until they restart.",
        "off": "{profile} runs commands on the host again.",
        "every": "every profile",
        "allOn": "Turn on for every profile",
        "newChats": "New profiles start without it: turn it on for them here.",
        "saveFailed": "Could not save: {error}",
        "keep": "Keep for",
        "keepDays": "{n} days",
        "keepNote": "Each chat keeps its own sandbox. It pauses when the chat is idle and starts again on the next command. It is removed this long after the last command; /work is saved first and comes back in the chat's next sandbox."
      },
      "lend": {
        "label": "Lend sandboxes",
        "max": "{n} at a time",
        "maxLabel": "Sandboxes this Studio may have running here at once"
      },
      "state": {
        "exited": "paused",
        "paused": "paused"
      },
      "history": {
        "title": "History",
        "intro": "What happened to each sandbox, kept after it is gone.",
        "show": "Show history",
        "hide": "Hide history",
        "empty": "Nothing has happened yet.",
        "events": {
          "created": "made",
          "resumed": "started again",
          "paused": "paused",
          "exec": "ran",
          "saved": "/work saved",
          "not_saved": "/work not saved",
          "restored": "/work restored",
          "removed": "removed"
        }
      }
    }
  },
  "de": {
    "sandbox": {
      "title": "Sandboxes",
      "intro": "Wegwerf-Linux-Container, in denen Agenten etwas sauber ausprobieren: Installationen, andere Distributionen, fremder Code. Jeder wird nach Ablauf seiner Zeit entfernt.",
      "empty": "Gerade keine Sandboxes. Agenten erstellen eine mit dem Sandbox-Werkzeug, wenn ein sauberes oder anderes System hilft.",
      "expires": "wird um {time} entfernt",
      "internet": "Internet",
      "offline": "kein Netzwerk",
      "remove": "Entfernen",
      "removeConfirm": "Diese Sandbox mit allem Inhalt entfernen?",
      "loadFailed": "Sandboxes konnten nicht geladen werden: {error}. Prüfe, ob Docker erreichbar ist, und drücke Aktualisieren.",
      "refresh": "Aktualisieren",
      "removed": "Sandbox entfernt",
      "removeFailed": "Sandbox konnte nicht entfernt werden: {error}",
      "net": {
        "title": "Internet für Sandboxes",
        "intro": "Sandboxes mit Internet erreichen weder dein LAN noch das Internet direkt. Ihr einziger Weg nach draußen ist der Proxy von Studio, der jede Seite prüft und jeden Aufruf protokolliert.",
        "mode": "Welche Seiten",
        "allowlist": "Nur die erlaubten Seiten",
        "blocklist": "Jede Seite außer den gesperrten",
        "log": "Jede öffentliche Seite (nur protokollieren)",
        "allow": "Erlaubte Seiten, eine pro Zeile. Jede gilt auch für ihre Subdomains.",
        "block": "Gesperrte Seiten, eine pro Zeile",
        "save": "Regeln speichern",
        "saved": "Regeln gespeichert. Laufende Sandboxes nutzen sie sofort.",
        "saveFailed": "Die Regeln konnten nicht gespeichert werden: {error}",
        "calls": "Letzte Aufrufe",
        "onlyBlocked": "Nur abgelehnte Aufrufe",
        "noCalls": "Noch keine Aufrufe.",
        "allowed": "erlaubt",
        "refused": "abgelehnt",
        "lanNote": "Dein LAN und andere private Adressen werden immer abgelehnt, auch im Modus „nur protokollieren“.",
        "loadFailed": "Die Aufrufe konnten nicht geladen werden: {error}. Prüfe, ob Docker erreichbar ist.",
        "reset": "Standardlisten verwenden"
      },
      "extraSites": "Für diese Sandbox zusätzlich erlaubt: {hosts}",
      "hostDown": "{host} antwortet nicht: {error}",
      "lent": "an ein gekoppeltes Studio verliehen",
      "where": {
        "title": "Wohin neue Sandboxes kommen",
        "label": "Wo",
        "here": "Dieses Studio",
        "auto": "Hier, oder ein gekoppeltes Studio, wenn voll",
        "on": "auf {host}",
        "workshop": "Auf Workshop (Netzwerk standardmäßig aus)",
        "saved": "Gespeichert. Neue Sandboxes kommen dorthin, außer ein Agent sagt etwas anderes."
      },
      "network": {
        "label": "Netzwerk",
        "none": "Kein Netzwerk",
        "internet": "Internet über Studios Proxy",
        "workshop": "Netzwerk an (kein Proxy: erreicht dein LAN)",
        "workshopNote": "Auf Workshop ist das Netzwerk aus, bis du es für ein Profil einschaltest, und Workshops Limits für Studio müssen es erlauben (network=on in WORKSHOP_LIMITS_HERMES). Workshop hat keinen Proxy, also erreicht eine Sandbox mit Netzwerk dort dein LAN."
      },
      "kind": {
        "label": "Art",
        "container": "Container",
        "vm": "MicroVM (sbx)",
        "vmMissing": "MicroVMs gibt es hier nicht: {reason}"
      },
      "agents": {
        "title": "Agenten arbeiten in einer Sandbox",
        "intro": "Ist das für ein Hermes-Profil an, läuft jeder Befehl seines Modells (Terminal, Code, Dateiwerkzeuge) in einer Wegwerf-Sandbox statt auf diesem Rechner. Studio überspringt dort die Befehlsabfragen von Hermes, damit Auto- und Yolo-Läufe sicher bleiben: die Sandbox ist die Grenze.",
        "toggle": "In einer Sandbox arbeiten für {profile}",
        "inSandbox": "in einer Sandbox",
        "onHost": "auf dem Host ({backend})",
        "on": "{profile} arbeitet jetzt in einer Sandbox. Offene Chats behalten ihr altes Terminal, bis sie neu starten.",
        "off": "{profile} führt Befehle wieder auf dem Host aus.",
        "every": "jedes Profil",
        "allOn": "Für jedes Profil einschalten",
        "newChats": "Neue Profile starten ohne: schalte es hier für sie ein.",
        "saveFailed": "Konnte nicht speichern: {error}",
        "keep": "Behalten",
        "keepDays": "{n} Tage",
        "keepNote": "Jeder Chat hat seine eigene Sandbox. Sie pausiert, wenn der Chat ruht, und startet beim nächsten Befehl wieder. Sie wird so lange nach dem letzten Befehl entfernt; /work wird vorher gesichert und kommt in der nächsten Sandbox des Chats zurück."
      },
      "lend": {
        "label": "Sandboxes verleihen",
        "max": "{n} gleichzeitig",
        "maxLabel": "Wie viele Sandboxes dieses Studio hier gleichzeitig laufen lassen darf"
      },
      "state": {
        "exited": "pausiert",
        "paused": "pausiert"
      },
      "history": {
        "title": "Verlauf",
        "intro": "Was mit jeder Sandbox passiert ist, auch nachdem sie weg ist.",
        "show": "Verlauf zeigen",
        "hide": "Verlauf ausblenden",
        "empty": "Noch nichts passiert.",
        "events": {
          "created": "erstellt",
          "resumed": "wieder gestartet",
          "paused": "pausiert",
          "exec": "ausgeführt",
          "saved": "/work gesichert",
          "not_saved": "/work nicht gesichert",
          "restored": "/work wiederhergestellt",
          "removed": "entfernt"
        }
      }
    }
  },
  "es": {
    "sandbox": {
      "title": "Sandboxes",
      "intro": "Contenedores Linux desechables donde los agentes prueban cosas en un entorno limpio: instalaciones, otras distros, código no fiable. Cada uno se elimina cuando vence su tiempo.",
      "empty": "No hay sandboxes ahora. Los agentes crean una con la herramienta de sandbox cuando un sistema limpio o distinto ayuda.",
      "expires": "se elimina a las {time}",
      "internet": "internet",
      "offline": "sin red",
      "remove": "Eliminar",
      "removeConfirm": "¿Eliminar esta sandbox y todo lo que contiene?",
      "loadFailed": "No se pudieron cargar las sandboxes: {error}. Comprueba que Docker esté accesible y pulsa Actualizar.",
      "refresh": "Actualizar",
      "removed": "Sandbox eliminada",
      "removeFailed": "No se pudo eliminar la sandbox: {error}",
      "net": {
        "title": "Internet para los sandboxes",
        "intro": "Los sandboxes con internet no llegan directamente a tu LAN ni a internet. Su única salida es el proxy de Studio, que revisa cada sitio y registra cada llamada.",
        "mode": "Qué sitios",
        "allowlist": "Solo los sitios permitidos",
        "blocklist": "Cualquier sitio salvo los bloqueados",
        "log": "Cualquier sitio público (solo registrar)",
        "allow": "Sitios permitidos, uno por línea. Cada uno incluye sus subdominios.",
        "block": "Sitios bloqueados, uno por línea",
        "save": "Guardar reglas",
        "saved": "Reglas guardadas. Los sandboxes en marcha ya las usan.",
        "saveFailed": "No se pudieron guardar las reglas: {error}",
        "calls": "Llamadas recientes",
        "onlyBlocked": "Solo llamadas rechazadas",
        "noCalls": "Aún no hay llamadas.",
        "allowed": "permitida",
        "refused": "rechazada",
        "lanNote": "Tu LAN y otras direcciones privadas siempre se rechazan, incluso en modo solo registrar.",
        "loadFailed": "No se pudieron cargar las llamadas: {error}. Comprueba que Docker esté accesible.",
        "reset": "Usar las listas predeterminadas"
      },
      "extraSites": "También permitido para este sandbox: {hosts}",
      "hostDown": "{host} no responde: {error}",
      "lent": "prestado a un Studio emparejado",
      "where": {
        "title": "Dónde van los sandboxes nuevos",
        "label": "Dónde",
        "here": "Este Studio",
        "auto": "Aquí, o un Studio emparejado si está lleno",
        "on": "en {host}",
        "workshop": "En Workshop (red apagada por defecto)",
        "saved": "Guardado. Los sandboxes nuevos van allí salvo que un agente diga otra cosa."
      },
      "network": {
        "label": "Red",
        "none": "Sin red",
        "internet": "Internet a través del proxy de Studio",
        "workshop": "Red activada (sin proxy: llega a tu LAN)",
        "workshopNote": "En Workshop la red está apagada hasta que la actives para un perfil, y los límites de Workshop para Studio deben permitirlo (network=on en WORKSHOP_LIMITS_HERMES). Workshop no tiene proxy, así que un sandbox con red allí puede llegar a tu LAN."
      },
      "kind": {
        "label": "Tipo",
        "container": "Contenedor",
        "vm": "MicroVM (sbx)",
        "vmMissing": "Aquí no hay MicroVMs: {reason}"
      },
      "agents": {
        "title": "Los agentes trabajan en un sandbox",
        "intro": "Si está activado para un perfil de Hermes, cada comando que ejecuta su modelo (terminal, código, archivos) se ejecuta en un sandbox desechable y no en esta máquina. Studio omite allí las preguntas de Hermes, así las ejecuciones auto y yolo siguen siendo seguras: el sandbox es el límite.",
        "toggle": "Trabajar en un sandbox para {profile}",
        "inSandbox": "en un sandbox",
        "onHost": "en el host ({backend})",
        "on": "{profile} ahora trabaja en un sandbox. Los chats abiertos mantienen su terminal hasta reiniciarse.",
        "off": "{profile} vuelve a ejecutar comandos en el host.",
        "every": "todos los perfiles",
        "allOn": "Activar para todos los perfiles",
        "newChats": "Los perfiles nuevos empiezan sin esto: actívalo aquí.",
        "saveFailed": "No se pudo guardar: {error}",
        "keep": "Conservar",
        "keepDays": "{n} días",
        "keepNote": "Cada chat tiene su propio sandbox. Se pausa cuando el chat está inactivo y arranca de nuevo con el siguiente comando. Se elimina este tiempo después del último comando; /work se guarda antes y vuelve en el siguiente sandbox del chat."
      },
      "lend": {
        "label": "Prestar sandboxes",
        "max": "{n} a la vez",
        "maxLabel": "Cuántos sandboxes puede tener ese Studio aquí a la vez"
      },
      "state": {
        "exited": "en pausa",
        "paused": "en pausa"
      },
      "history": {
        "title": "Historial",
        "intro": "Lo que pasó con cada sandbox, guardado aunque ya no exista.",
        "show": "Ver historial",
        "hide": "Ocultar historial",
        "empty": "Aún no ha pasado nada.",
        "events": {
          "created": "creado",
          "resumed": "arrancado de nuevo",
          "paused": "pausado",
          "exec": "ejecutó",
          "saved": "/work guardado",
          "not_saved": "/work no guardado",
          "restored": "/work restaurado",
          "removed": "eliminado"
        }
      }
    }
  },
  "fr": {
    "sandbox": {
      "title": "Sandboxes",
      "intro": "Conteneurs Linux jetables où les agents testent des choses dans un environnement propre : installations, autres distributions, code non fiable. Chacun est supprimé à la fin de son temps.",
      "empty": "Aucune sandbox pour l’instant. Les agents en créent une avec l’outil sandbox quand un système propre ou différent aide.",
      "expires": "supprimée à {time}",
      "internet": "internet",
      "offline": "pas de réseau",
      "remove": "Supprimer",
      "removeConfirm": "Supprimer cette sandbox et tout son contenu ?",
      "loadFailed": "Impossible de charger les sandboxes : {error}. Vérifiez que Docker est joignable, puis appuyez sur Actualiser.",
      "refresh": "Actualiser",
      "removed": "Sandbox supprimée",
      "removeFailed": "Impossible de supprimer la sandbox : {error}",
      "net": {
        "title": "Internet pour les sandboxes",
        "intro": "Les sandboxes avec internet n’atteignent ni votre réseau local ni internet directement. Leur seule sortie est le proxy de Studio, qui vérifie chaque site et journalise chaque appel.",
        "mode": "Quels sites",
        "allowlist": "Seulement les sites autorisés",
        "blocklist": "Tout site sauf ceux bloqués",
        "log": "Tout site public (journal seulement)",
        "allow": "Sites autorisés, un par ligne. Chacun couvre ses sous-domaines.",
        "block": "Sites bloqués, un par ligne",
        "save": "Enregistrer les règles",
        "saved": "Règles enregistrées. Les sandboxes en cours les utilisent déjà.",
        "saveFailed": "Impossible d’enregistrer les règles : {error}",
        "calls": "Appels récents",
        "onlyBlocked": "Seulement les appels refusés",
        "noCalls": "Aucun appel pour l’instant.",
        "allowed": "autorisé",
        "refused": "refusé",
        "lanNote": "Votre réseau local et les autres adresses privées sont toujours refusés, même en mode journal seulement.",
        "loadFailed": "Impossible de charger les appels : {error}. Vérifiez que Docker est joignable.",
        "reset": "Utiliser les listes par défaut"
      },
      "extraSites": "Aussi autorisé pour cette sandbox : {hosts}",
      "hostDown": "{host} ne répond pas : {error}",
      "lent": "prêté à un Studio appairé",
      "where": {
        "title": "Où vont les nouveaux sandboxes",
        "label": "Où",
        "here": "Ce Studio",
        "auto": "Ici, ou un Studio appairé si plein",
        "on": "sur {host}",
        "workshop": "Sur Workshop (réseau coupé par défaut)",
        "saved": "Enregistré. Les nouveaux sandboxes vont là, sauf si un agent dit autre chose."
      },
      "network": {
        "label": "Réseau",
        "none": "Pas de réseau",
        "internet": "Internet via le proxy de Studio",
        "workshop": "Réseau activé (sans proxy : atteint ton LAN)",
        "workshopNote": "Sur Workshop, le réseau est coupé tant que tu ne l'actives pas pour un profil, et les limites de Workshop pour Studio doivent l'autoriser (network=on dans WORKSHOP_LIMITS_HERMES). Workshop n'a pas de proxy : un sandbox avec réseau peut y atteindre ton LAN."
      },
      "kind": {
        "label": "Type",
        "container": "Conteneur",
        "vm": "MicroVM (sbx)",
        "vmMissing": "Pas de MicroVM ici : {reason}"
      },
      "agents": {
        "title": "Les agents travaillent dans un sandbox",
        "intro": "Activé pour un profil Hermes, chaque commande de son modèle (terminal, code, fichiers) tourne dans un sandbox jetable et non sur cette machine. Studio y saute les demandes de Hermes, donc les modes auto et yolo restent sûrs : le sandbox est la limite.",
        "toggle": "Travailler dans un sandbox pour {profile}",
        "inSandbox": "dans un sandbox",
        "onHost": "sur l'hôte ({backend})",
        "on": "{profile} travaille maintenant dans un sandbox. Les chats ouverts gardent leur terminal jusqu'au redémarrage.",
        "off": "{profile} exécute de nouveau les commandes sur l'hôte.",
        "every": "tous les profils",
        "allOn": "Activer pour tous les profils",
        "newChats": "Les nouveaux profils commencent sans : activez-le ici.",
        "saveFailed": "Échec de l'enregistrement : {error}",
        "keep": "Garder",
        "keepDays": "{n} jours",
        "keepNote": "Chaque chat a son propre bac à sable. Il se met en pause quand le chat est inactif et redémarre à la commande suivante. Il est supprimé ce délai après la dernière commande ; /work est sauvegardé avant et revient dans le prochain bac à sable du chat."
      },
      "lend": {
        "label": "Prêter des sandboxes",
        "max": "{n} à la fois",
        "maxLabel": "Nombre de sandboxes que ce Studio peut avoir ici en même temps"
      },
      "state": {
        "exited": "en pause",
        "paused": "en pause"
      },
      "history": {
        "title": "Historique",
        "intro": "Ce qui est arrivé à chaque bac à sable, gardé après sa suppression.",
        "show": "Voir l’historique",
        "hide": "Masquer l’historique",
        "empty": "Rien ne s’est encore passé.",
        "events": {
          "created": "créé",
          "resumed": "redémarré",
          "paused": "mis en pause",
          "exec": "a exécuté",
          "saved": "/work sauvegardé",
          "not_saved": "/work non sauvegardé",
          "restored": "/work restauré",
          "removed": "supprimé"
        }
      }
    }
  },
  "pt": {
    "sandbox": {
      "title": "Sandboxes",
      "intro": "Contêineres Linux descartáveis onde os agentes testam coisas num ambiente limpo: instalações, outras distros, código não confiável. Cada um é removido quando o tempo acaba.",
      "empty": "Nenhuma sandbox agora. Os agentes criam uma com a ferramenta de sandbox quando um sistema limpo ou diferente ajuda.",
      "expires": "removida às {time}",
      "internet": "internet",
      "offline": "sem rede",
      "remove": "Remover",
      "removeConfirm": "Remover esta sandbox e tudo dentro dela?",
      "loadFailed": "Não foi possível carregar as sandboxes: {error}. Verifique se o Docker está acessível e clique em Atualizar.",
      "refresh": "Atualizar",
      "removed": "Sandbox removida",
      "removeFailed": "Não foi possível remover a sandbox: {error}",
      "net": {
        "title": "Internet para os sandboxes",
        "intro": "Sandboxes com internet não alcançam sua LAN nem a internet diretamente. A única saída é o proxy do Studio, que verifica cada site e registra cada chamada.",
        "mode": "Quais sites",
        "allowlist": "Só os sites permitidos",
        "blocklist": "Qualquer site exceto os bloqueados",
        "log": "Qualquer site público (só registrar)",
        "allow": "Sites permitidos, um por linha. Cada um vale para seus subdomínios.",
        "block": "Sites bloqueados, um por linha",
        "save": "Salvar regras",
        "saved": "Regras salvas. Os sandboxes em execução já as usam.",
        "saveFailed": "Não foi possível salvar as regras: {error}",
        "calls": "Chamadas recentes",
        "onlyBlocked": "Só chamadas recusadas",
        "noCalls": "Nenhuma chamada ainda.",
        "allowed": "permitida",
        "refused": "recusada",
        "lanNote": "Sua LAN e outros endereços privados são sempre recusados, mesmo no modo só registrar.",
        "loadFailed": "Não foi possível carregar as chamadas: {error}. Verifique se o Docker está acessível.",
        "reset": "Usar as listas padrão"
      },
      "extraSites": "Também permitido para este sandbox: {hosts}",
      "hostDown": "{host} não responde: {error}",
      "lent": "emprestado a um Studio pareado",
      "where": {
        "title": "Para onde vão os sandboxes novos",
        "label": "Onde",
        "here": "Este Studio",
        "auto": "Aqui, ou um Studio pareado quando cheio",
        "on": "em {host}",
        "workshop": "No Workshop (rede desligada por padrão)",
        "saved": "Salvo. Sandboxes novos vão para lá, a menos que um agente diga outra coisa."
      },
      "network": {
        "label": "Rede",
        "none": "Sem rede",
        "internet": "Internet pelo proxy do Studio",
        "workshop": "Rede ligada (sem proxy: alcança sua LAN)",
        "workshopNote": "No Workshop a rede fica desligada até você ligá-la para um perfil, e os limites do Workshop para o Studio precisam permitir (network=on em WORKSHOP_LIMITS_HERMES). O Workshop não tem proxy, então um sandbox com rede lá pode alcançar sua LAN."
      },
      "kind": {
        "label": "Tipo",
        "container": "Contêiner",
        "vm": "MicroVM (sbx)",
        "vmMissing": "MicroVMs não estão disponíveis aqui: {reason}"
      },
      "agents": {
        "title": "Agentes trabalham em um sandbox",
        "intro": "Com isto ligado para um perfil do Hermes, cada comando do modelo (terminal, código, arquivos) roda num sandbox descartável e não nesta máquina. O Studio pula ali as perguntas do Hermes, então execuções auto e yolo continuam seguras: o sandbox é o limite.",
        "toggle": "Trabalhar em um sandbox para {profile}",
        "inSandbox": "em um sandbox",
        "onHost": "no host ({backend})",
        "on": "{profile} agora trabalha em um sandbox. Chats abertos mantêm o terminal antigo até reiniciar.",
        "off": "{profile} volta a rodar comandos no host.",
        "every": "todos os perfis",
        "allOn": "Ligar para todos os perfis",
        "newChats": "Perfis novos começam sem isto: ligue aqui.",
        "saveFailed": "Não foi possível salvar: {error}",
        "keep": "Manter por",
        "keepDays": "{n} dias",
        "keepNote": "Cada chat tem o seu próprio sandbox. Ele pausa quando o chat está parado e volta no próximo comando. É removido esse tempo depois do último comando; /work é salvo antes e volta no próximo sandbox do chat."
      },
      "lend": {
        "label": "Emprestar sandboxes",
        "max": "{n} por vez",
        "maxLabel": "Quantos sandboxes esse Studio pode ter aqui ao mesmo tempo"
      },
      "state": {
        "exited": "pausado",
        "paused": "pausado"
      },
      "history": {
        "title": "Histórico",
        "intro": "O que aconteceu com cada sandbox, guardado mesmo depois de removido.",
        "show": "Mostrar histórico",
        "hide": "Ocultar histórico",
        "empty": "Nada aconteceu ainda.",
        "events": {
          "created": "criado",
          "resumed": "iniciado de novo",
          "paused": "pausado",
          "exec": "executou",
          "saved": "/work salvo",
          "not_saved": "/work não salvo",
          "restored": "/work restaurado",
          "removed": "removido"
        }
      }
    }
  },
  "ru": {
    "sandbox": {
      "title": "Песочницы",
      "intro": "Одноразовые Linux-контейнеры, в которых агенты пробуют что-то в чистой среде: установки, другие дистрибутивы, недоверенный код. Каждый удаляется по истечении времени.",
      "empty": "Сейчас песочниц нет. Агенты создают их инструментом sandbox, когда нужна чистая или другая система.",
      "expires": "удалится в {time}",
      "internet": "интернет",
      "offline": "без сети",
      "remove": "Удалить",
      "removeConfirm": "Удалить эту песочницу со всем содержимым?",
      "loadFailed": "Не удалось загрузить песочницы: {error}. Проверьте, что Docker доступен, и нажмите «Обновить».",
      "refresh": "Обновить",
      "removed": "Песочница удалена",
      "removeFailed": "Не удалось удалить песочницу: {error}",
      "net": {
        "title": "Интернет для песочниц",
        "intro": "Песочницы с интернетом не могут напрямую выйти ни в вашу локальную сеть, ни в интернет. Их единственный выход — прокси Studio, который проверяет каждый сайт и записывает каждый запрос.",
        "mode": "Какие сайты",
        "allowlist": "Только разрешённые сайты",
        "blocklist": "Любые сайты, кроме заблокированных",
        "log": "Любые публичные сайты (только журнал)",
        "allow": "Разрешённые сайты, по одному в строке. Каждый включает свои поддомены.",
        "block": "Заблокированные сайты, по одному в строке",
        "save": "Сохранить правила",
        "saved": "Правила сохранены. Работающие песочницы уже их используют.",
        "saveFailed": "Не удалось сохранить правила: {error}",
        "calls": "Последние запросы",
        "onlyBlocked": "Только отклонённые запросы",
        "noCalls": "Запросов пока нет.",
        "allowed": "разрешён",
        "refused": "отклонён",
        "lanNote": "Ваша локальная сеть и другие частные адреса всегда отклоняются, даже в режиме «только журнал».",
        "loadFailed": "Не удалось загрузить запросы: {error}. Проверьте, что Docker доступен.",
        "reset": "Вернуть списки по умолчанию"
      },
      "extraSites": "Также разрешено для этой песочницы: {hosts}",
      "hostDown": "{host} не отвечает: {error}",
      "lent": "одолжена связанной Studio",
      "where": {
        "title": "Где создаются новые песочницы",
        "label": "Где",
        "here": "Эта Studio",
        "auto": "Здесь, или связанная Studio, если места нет",
        "on": "на {host}",
        "workshop": "В Workshop (сеть выключена по умолчанию)",
        "saved": "Сохранено. Новые песочницы создаются там, если агент не укажет иное."
      },
      "network": {
        "label": "Сеть",
        "none": "Без сети",
        "internet": "Интернет через прокси Studio",
        "workshop": "Сеть включена (без прокси: доступна ваша LAN)",
        "workshopNote": "В Workshop сеть выключена, пока вы не включите её для профиля, и лимиты Workshop для Studio должны это разрешать (network=on в WORKSHOP_LIMITS_HERMES). У Workshop нет прокси, поэтому песочница с сетью там видит вашу LAN."
      },
      "kind": {
        "label": "Тип",
        "container": "Контейнер",
        "vm": "MicroVM (sbx)",
        "vmMissing": "MicroVM здесь недоступны: {reason}"
      },
      "agents": {
        "title": "Агенты работают в песочнице",
        "intro": "Если включено для профиля Hermes, каждая команда его модели (терминал, код, файлы) выполняется в одноразовой песочнице, а не на этой машине. Studio там пропускает вопросы Hermes, поэтому режимы auto и yolo остаются безопасными: граница — сама песочница.",
        "toggle": "Работать в песочнице для {profile}",
        "inSandbox": "в песочнице",
        "onHost": "на хосте ({backend})",
        "on": "{profile} теперь работает в песочнице. Открытые чаты сохраняют старый терминал до перезапуска.",
        "off": "{profile} снова выполняет команды на хосте.",
        "every": "все профили",
        "allOn": "Включить для всех профилей",
        "newChats": "Новые профили начинают без этого: включите здесь.",
        "saveFailed": "Не удалось сохранить: {error}",
        "keep": "Хранить",
        "keepDays": "{n} дн.",
        "keepNote": "У каждого чата своя песочница. Она приостанавливается, когда чат простаивает, и запускается снова при следующей команде. Она удаляется через это время после последней команды; /work сохраняется заранее и возвращается в следующей песочнице чата."
      },
      "lend": {
        "label": "Одалживать песочницы",
        "max": "{n} одновременно",
        "maxLabel": "Сколько песочниц эта Studio может держать здесь одновременно"
      },
      "state": {
        "exited": "на паузе",
        "paused": "на паузе"
      },
      "history": {
        "title": "История",
        "intro": "Что происходило с каждой песочницей; хранится и после удаления.",
        "show": "Показать историю",
        "hide": "Скрыть историю",
        "empty": "Пока ничего не произошло.",
        "events": {
          "created": "создана",
          "resumed": "запущена снова",
          "paused": "на паузе",
          "exec": "выполнено",
          "saved": "/work сохранён",
          "not_saved": "/work не сохранён",
          "restored": "/work восстановлен",
          "removed": "удалена"
        }
      }
    }
  },
  "tr": {
    "sandbox": {
      "title": "Sandbox'lar",
      "intro": "Ajanların temiz bir ortamda bir şeyler denediği geçici Linux kapsayıcıları: kurulumlar, diğer dağıtımlar, güvenilmeyen kod. Her biri süresi dolunca kaldırılır.",
      "empty": "Şu an sandbox yok. Ajanlar temiz veya farklı bir sistem gerektiğinde sandbox aracıyla bir tane oluşturur.",
      "expires": "{time} saatinde kaldırılır",
      "internet": "internet",
      "offline": "ağ yok",
      "remove": "Kaldır",
      "removeConfirm": "Bu sandbox ve içindeki her şey kaldırılsın mı?",
      "loadFailed": "Sandbox'lar yüklenemedi: {error}. Docker'a erişilebildiğini kontrol edip Yenile'ye basın.",
      "refresh": "Yenile",
      "removed": "Sandbox kaldırıldı",
      "removeFailed": "Sandbox kaldırılamadı: {error}",
      "net": {
        "title": "Sanal alanlar için internet",
        "intro": "İnternetli sanal alanlar yerel ağınıza da internete de doğrudan ulaşamaz. Tek çıkışları, her siteyi denetleyen ve her isteği kaydeden Studio proxy'sidir.",
        "mode": "Hangi siteler",
        "allowlist": "Yalnızca izin verilen siteler",
        "blocklist": "Engellenenler dışında her site",
        "log": "Her genel site (yalnızca kayıt)",
        "allow": "İzin verilen siteler, satır başına bir tane. Her biri alt alan adlarını da kapsar.",
        "block": "Engellenen siteler, satır başına bir tane",
        "save": "Kuralları kaydet",
        "saved": "Kurallar kaydedildi. Çalışan sanal alanlar artık bunları kullanıyor.",
        "saveFailed": "Kurallar kaydedilemedi: {error}",
        "calls": "Son istekler",
        "onlyBlocked": "Yalnızca reddedilen istekler",
        "noCalls": "Henüz istek yok.",
        "allowed": "izin verildi",
        "refused": "reddedildi",
        "lanNote": "Yerel ağınız ve diğer özel adresler, yalnızca kayıt modunda bile her zaman reddedilir.",
        "loadFailed": "İstekler yüklenemedi: {error}. Docker'a ulaşılabildiğini kontrol edin.",
        "reset": "Varsayılan listeleri kullan"
      },
      "extraSites": "Bu sanal alan için ayrıca izin verilenler: {hosts}",
      "hostDown": "{host} yanıt vermiyor: {error}",
      "lent": "eşlenmiş bir Studio'ya ödünç",
      "where": {
        "title": "Yeni sandbox'lar nereye gider",
        "label": "Nerede",
        "here": "Bu Studio",
        "auto": "Burada, doluysa eşlenmiş bir Studio",
        "on": "{host} üzerinde",
        "workshop": "Workshop'ta (ağ varsayılan olarak kapalı)",
        "saved": "Kaydedildi. Bir ajan aksini söylemedikçe yeni sandbox'lar oraya gider."
      },
      "network": {
        "label": "Ağ",
        "none": "Ağ yok",
        "internet": "Studio proxy'si üzerinden internet",
        "workshop": "Ağ açık (proxy yok: LAN'ınıza ulaşır)",
        "workshopNote": "Workshop'ta ağ, bir profil için açana kadar kapalıdır ve Workshop'un Studio limitleri buna izin vermelidir (WORKSHOP_LIMITS_HERMES içinde network=on). Workshop'ta proxy yoktur, bu yüzden ağı açık bir sandbox LAN'ınıza ulaşabilir."
      },
      "kind": {
        "label": "Tür",
        "container": "Konteyner",
        "vm": "MicroVM (sbx)",
        "vmMissing": "MicroVM burada yok: {reason}"
      },
      "agents": {
        "title": "Ajanlar bir sandbox'ta çalışır",
        "intro": "Bir Hermes profili için açıksa, modelinin çalıştırdığı her komut (terminal, kod, dosya araçları) bu makine yerine atılabilir bir sandbox'ta çalışır. Studio orada Hermes'in komut sorularını atlar; auto ve yolo çalıştırmaları güvenli kalır: sınır sandbox'tır.",
        "toggle": "{profile} için sandbox'ta çalış",
        "inSandbox": "sandbox'ta",
        "onHost": "ana makinede ({backend})",
        "on": "{profile} artık bir sandbox'ta çalışıyor. Açık sohbetler yeniden başlayana kadar eski terminali kullanır.",
        "off": "{profile} komutları yeniden ana makinede çalıştırıyor.",
        "every": "her profil",
        "allOn": "Her profil için aç",
        "newChats": "Yeni profiller bunsuz başlar: burada açın.",
        "saveFailed": "Kaydedilemedi: {error}",
        "keep": "Saklama süresi",
        "keepDays": "{n} gün",
        "keepNote": "Her sohbetin kendi sanal alanı vardır. Sohbet boştayken duraklar ve bir sonraki komutta yeniden başlar. Son komuttan bu kadar sonra kaldırılır; /work önce kaydedilir ve sohbetin bir sonraki sanal alanına geri gelir."
      },
      "lend": {
        "label": "Sandbox ödünç ver",
        "max": "aynı anda {n}",
        "maxLabel": "O Studio'nun burada aynı anda çalıştırabileceği sandbox sayısı"
      },
      "state": {
        "exited": "duraklatıldı",
        "paused": "duraklatıldı"
      },
      "history": {
        "title": "Geçmiş",
        "intro": "Her sanal alana ne olduğu; kaldırıldıktan sonra da saklanır.",
        "show": "Geçmişi göster",
        "hide": "Geçmişi gizle",
        "empty": "Henüz bir şey olmadı.",
        "events": {
          "created": "oluşturuldu",
          "resumed": "yeniden başladı",
          "paused": "duraklatıldı",
          "exec": "çalıştırdı",
          "saved": "/work kaydedildi",
          "not_saved": "/work kaydedilmedi",
          "restored": "/work geri yüklendi",
          "removed": "kaldırıldı"
        }
      }
    }
  },
  "ar": {
    "sandbox": {
      "title": "بيئات الاختبار",
      "intro": "حاويات لينكس مؤقتة يجرّب فيها الوكلاء أشياء في بيئة نظيفة: التثبيتات، توزيعات أخرى، شيفرة غير موثوقة. تُزال كل واحدة عند انتهاء وقتها.",
      "empty": "لا توجد بيئات اختبار الآن. ينشئ الوكلاء واحدة بأداة sandbox عندما يفيد نظام نظيف أو مختلف.",
      "expires": "تُزال عند {time}",
      "internet": "إنترنت",
      "offline": "بلا شبكة",
      "remove": "إزالة",
      "removeConfirm": "إزالة بيئة الاختبار هذه وكل ما فيها؟",
      "loadFailed": "تعذّر تحميل بيئات الاختبار: {error}. تحقق من إمكانية الوصول إلى Docker ثم اضغط تحديث.",
      "refresh": "تحديث",
      "removed": "أُزيلت بيئة الاختبار",
      "removeFailed": "تعذّرت إزالة بيئة الاختبار: {error}",
      "net": {
        "title": "الإنترنت لبيئات الاختبار",
        "intro": "لا تصل بيئات الاختبار المتصلة بالإنترنت إلى شبكتك المحلية ولا إلى الإنترنت مباشرة. طريقها الوحيد هو وكيل Studio الذي يفحص كل موقع ويسجّل كل طلب.",
        "mode": "أي مواقع",
        "allowlist": "المواقع المسموح بها فقط",
        "blocklist": "أي موقع عدا المحظورة",
        "log": "أي موقع عام (تسجيل فقط)",
        "allow": "المواقع المسموح بها، واحد في كل سطر. يشمل كل منها نطاقاته الفرعية.",
        "block": "المواقع المحظورة، واحد في كل سطر",
        "save": "حفظ القواعد",
        "saved": "حُفظت القواعد. تستخدمها بيئات الاختبار العاملة الآن.",
        "saveFailed": "تعذّر حفظ القواعد: {error}",
        "calls": "الطلبات الأخيرة",
        "onlyBlocked": "الطلبات المرفوضة فقط",
        "noCalls": "لا توجد طلبات بعد.",
        "allowed": "مسموح",
        "refused": "مرفوض",
        "lanNote": "تُرفض شبكتك المحلية والعناوين الخاصة الأخرى دائمًا، حتى في وضع التسجيل فقط.",
        "loadFailed": "تعذّر تحميل الطلبات: {error}. تحقّق من إمكانية الوصول إلى Docker.",
        "reset": "استخدام القوائم الافتراضية"
      },
      "extraSites": "مسموح أيضًا لهذه البيئة: {hosts}",
      "hostDown": "{host} لا يستجيب: {error}",
      "lent": "مُعار إلى Studio مقترن",
      "where": {
        "title": "أين تُنشأ البيئات المعزولة الجديدة",
        "label": "أين",
        "here": "هذا الـ Studio",
        "auto": "هنا، أو Studio مقترن عند الامتلاء",
        "on": "على {host}",
        "workshop": "على Workshop (الشبكة مطفأة افتراضيًا)",
        "saved": "تم الحفظ. تُنشأ البيئات الجديدة هناك ما لم يحدد الوكيل غير ذلك."
      },
      "network": {
        "label": "الشبكة",
        "none": "بلا شبكة",
        "internet": "الإنترنت عبر وكيل Studio",
        "workshop": "الشبكة مفعّلة (بلا وكيل: تصل إلى شبكتك المحلية)",
        "workshopNote": "على Workshop تكون الشبكة مطفأة حتى تفعّلها لملف شخصي، ويجب أن تسمح حدود Workshop لـ Studio بذلك (network=on في WORKSHOP_LIMITS_HERMES). لا يوجد وكيل في Workshop، لذا يمكن لصندوق رمل بشبكة هناك أن يصل إلى شبكتك المحلية."
      },
      "kind": {
        "label": "النوع",
        "container": "حاوية",
        "vm": "MicroVM (sbx)",
        "vmMissing": "لا تتوفر MicroVM هنا: {reason}"
      },
      "agents": {
        "title": "الوكلاء يعملون في بيئة معزولة",
        "intro": "عند تشغيله لملف Hermes، يعمل كل أمر ينفذه نموذجه (الطرفية، الكود، أدوات الملفات) في بيئة معزولة مؤقتة بدلاً من هذا الجهاز. يتخطى Studio هناك أسئلة Hermes، فتبقى أوضاع auto وyolo آمنة: البيئة المعزولة هي الحد.",
        "toggle": "العمل في بيئة معزولة لـ {profile}",
        "inSandbox": "في بيئة معزولة",
        "onHost": "على المضيف ({backend})",
        "on": "{profile} يعمل الآن في بيئة معزولة. المحادثات المفتوحة تحتفظ بطرفيتها حتى تُعاد.",
        "off": "{profile} ينفذ الأوامر على المضيف مرة أخرى.",
        "every": "كل الملفات",
        "allOn": "تشغيل لكل الملفات",
        "newChats": "الملفات الجديدة تبدأ بدونه: شغّله هنا.",
        "saveFailed": "تعذر الحفظ: {error}",
        "keep": "الاحتفاظ لمدة",
        "keepDays": "{n} أيام",
        "keepNote": "لكل محادثة صندوقها الخاص. يتوقف مؤقتًا عندما تكون المحادثة خاملة ويعود مع الأمر التالي. يُحذف بعد هذه المدة من آخر أمر؛ تُحفظ /work أولًا وتعود في الصندوق التالي للمحادثة."
      },
      "lend": {
        "label": "إعارة البيئات المعزولة",
        "max": "{n} في الوقت نفسه",
        "maxLabel": "عدد البيئات التي يمكن لذلك الـ Studio تشغيلها هنا في الوقت نفسه"
      },
      "state": {
        "exited": "متوقف مؤقتًا",
        "paused": "متوقف مؤقتًا"
      },
      "history": {
        "title": "السجل",
        "intro": "ما حدث لكل صندوق، ويبقى بعد حذفه.",
        "show": "عرض السجل",
        "hide": "إخفاء السجل",
        "empty": "لم يحدث شيء بعد.",
        "events": {
          "created": "أُنشئ",
          "resumed": "بدأ من جديد",
          "paused": "أُوقف مؤقتًا",
          "exec": "نفّذ",
          "saved": "حُفظت /work",
          "not_saved": "لم تُحفظ /work",
          "restored": "استُعيدت /work",
          "removed": "حُذف"
        }
      }
    }
  },
  "ja": {
    "sandbox": {
      "title": "サンドボックス",
      "intro": "エージェントがクリーンな環境で試すための使い捨て Linux コンテナ（インストール、別のディストリ、信頼できないコード）。時間が来ると削除されます。",
      "empty": "今はサンドボックスがありません。クリーンな環境や別のシステムが役立つとき、エージェントがサンドボックスツールで作成します。",
      "expires": "{time} に削除",
      "internet": "インターネット",
      "offline": "ネットワークなし",
      "remove": "削除",
      "removeConfirm": "このサンドボックスと中身をすべて削除しますか？",
      "loadFailed": "サンドボックスを読み込めませんでした: {error}。Docker に接続できるか確認して、更新を押してください。",
      "refresh": "更新",
      "removed": "サンドボックスを削除しました",
      "removeFailed": "サンドボックスを削除できませんでした: {error}",
      "net": {
        "title": "サンドボックスのインターネット",
        "intro": "インターネット付きのサンドボックスは、LAN にもインターネットにも直接つながりません。外に出る道は Studio のプロキシだけで、サイトごとに確認し、すべての通信を記録します。",
        "mode": "許可するサイト",
        "allowlist": "許可したサイトだけ",
        "blocklist": "ブロックしたサイト以外すべて",
        "log": "すべての公開サイト（記録のみ）",
        "allow": "許可するサイト（1 行に 1 つ。サブドメインも含みます）",
        "block": "ブロックするサイト（1 行に 1 つ）",
        "save": "ルールを保存",
        "saved": "ルールを保存しました。実行中のサンドボックスにもすぐ適用されます。",
        "saveFailed": "ルールを保存できませんでした: {error}",
        "calls": "最近の通信",
        "onlyBlocked": "拒否された通信だけ",
        "noCalls": "まだ通信はありません。",
        "allowed": "許可",
        "refused": "拒否",
        "lanNote": "LAN とその他のプライベートアドレスは、記録のみモードでも常に拒否されます。",
        "loadFailed": "通信を読み込めませんでした: {error}。Docker に接続できるか確認してください。",
        "reset": "既定のリストに戻す"
      },
      "extraSites": "このサンドボックスだけ追加で許可: {hosts}",
      "hostDown": "{host} が応答しません: {error}",
      "lent": "ペアの Studio に貸し出し中",
      "where": {
        "title": "新しいサンドボックスの作成先",
        "label": "場所",
        "here": "この Studio",
        "auto": "ここ、満杯ならペアの Studio",
        "on": "{host} 上",
        "workshop": "Workshop 上（既定でネットワークなし）",
        "saved": "保存しました。エージェントが指定しない限り、新しいサンドボックスはそこに作られます。"
      },
      "network": {
        "label": "ネットワーク",
        "none": "ネットワークなし",
        "internet": "Studio のプロキシ経由でインターネット",
        "workshop": "ネットワークあり（プロキシなし：LAN に届きます）",
        "workshopNote": "Workshop ではプロファイルごとにオンにするまでネットワークはオフです。Studio 用の Workshop の制限でも許可が必要です（WORKSHOP_LIMITS_HERMES に network=on）。Workshop にはプロキシがないため、ネットワークありのサンドボックスは LAN に届きます。"
      },
      "kind": {
        "label": "種類",
        "container": "コンテナー",
        "vm": "MicroVM (sbx)",
        "vmMissing": "ここでは MicroVM を使えません: {reason}"
      },
      "agents": {
        "title": "エージェントはサンドボックスで作業",
        "intro": "Hermes プロファイルでオンにすると、モデルが実行するすべてのコマンド (ターミナル、コード、ファイル操作) がこのマシンではなく使い捨てのサンドボックスで動きます。そこでは Hermes の確認を省くので、auto や yolo でも安全です。限界はサンドボックスです。",
        "toggle": "{profile} をサンドボックスで作業",
        "inSandbox": "サンドボックス内",
        "onHost": "ホスト上 ({backend})",
        "on": "{profile} はサンドボックスで作業します。開いているチャットは再起動まで以前のターミナルのままです。",
        "off": "{profile} は再びホストでコマンドを実行します。",
        "every": "すべてのプロファイル",
        "allOn": "すべてのプロファイルでオン",
        "newChats": "新しいプロファイルはオフで始まります。ここでオンにしてください。",
        "saveFailed": "保存できませんでした: {error}",
        "keep": "保持期間",
        "keepDays": "{n} 日",
        "keepNote": "チャットごとに専用のサンドボックスがあります。チャットが止まっている間は一時停止し、次のコマンドで再開します。最後のコマンドからこの期間が過ぎると削除されます。/work は先に保存され、そのチャットの次のサンドボックスに戻ります。"
      },
      "lend": {
        "label": "サンドボックスを貸す",
        "max": "同時に {n}",
        "maxLabel": "その Studio がここで同時に動かせるサンドボックス数"
      },
      "state": {
        "exited": "一時停止中",
        "paused": "一時停止中"
      },
      "history": {
        "title": "履歴",
        "intro": "各サンドボックスで起きたこと。削除後も残ります。",
        "show": "履歴を表示",
        "hide": "履歴を隠す",
        "empty": "まだ何も起きていません。",
        "events": {
          "created": "作成",
          "resumed": "再開",
          "paused": "一時停止",
          "exec": "実行",
          "saved": "/work を保存",
          "not_saved": "/work を保存できず",
          "restored": "/work を復元",
          "removed": "削除"
        }
      }
    }
  },
  "ko": {
    "sandbox": {
      "title": "샌드박스",
      "intro": "에이전트가 깨끗한 환경에서 시험해 보는 일회용 Linux 컨테이너입니다: 설치, 다른 배포판, 신뢰할 수 없는 코드. 시간이 지나면 각각 삭제됩니다.",
      "empty": "지금은 샌드박스가 없습니다. 깨끗하거나 다른 시스템이 도움이 될 때 에이전트가 샌드박스 도구로 만듭니다.",
      "expires": "{time}에 삭제",
      "internet": "인터넷",
      "offline": "네트워크 없음",
      "remove": "삭제",
      "removeConfirm": "이 샌드박스와 안의 모든 것을 삭제할까요?",
      "loadFailed": "샌드박스를 불러오지 못했습니다: {error}. Docker에 연결되는지 확인한 뒤 새로고침을 누르세요.",
      "refresh": "새로고침",
      "removed": "샌드박스를 삭제했습니다",
      "removeFailed": "샌드박스를 삭제하지 못했습니다: {error}",
      "net": {
        "title": "샌드박스 인터넷",
        "intro": "인터넷이 켜진 샌드박스는 LAN이나 인터넷에 직접 닿지 않습니다. 밖으로 나가는 길은 Studio 프록시뿐이며, 사이트마다 확인하고 모든 요청을 기록합니다.",
        "mode": "허용할 사이트",
        "allowlist": "허용한 사이트만",
        "blocklist": "차단한 사이트를 뺀 모든 사이트",
        "log": "모든 공개 사이트(기록만)",
        "allow": "허용할 사이트, 한 줄에 하나. 하위 도메인도 포함됩니다.",
        "block": "차단할 사이트, 한 줄에 하나",
        "save": "규칙 저장",
        "saved": "규칙을 저장했습니다. 실행 중인 샌드박스에 바로 적용됩니다.",
        "saveFailed": "규칙을 저장하지 못했습니다: {error}",
        "calls": "최근 요청",
        "onlyBlocked": "거부된 요청만",
        "noCalls": "아직 요청이 없습니다.",
        "allowed": "허용",
        "refused": "거부",
        "lanNote": "LAN과 다른 사설 주소는 기록만 모드에서도 항상 거부됩니다.",
        "loadFailed": "요청을 불러오지 못했습니다: {error}. Docker에 연결되는지 확인하세요.",
        "reset": "기본 목록 사용"
      },
      "extraSites": "이 샌드박스에만 추가로 허용: {hosts}",
      "hostDown": "{host}이(가) 응답하지 않습니다: {error}",
      "lent": "페어링된 Studio에 빌려줌",
      "where": {
        "title": "새 샌드박스 위치",
        "label": "위치",
        "here": "이 Studio",
        "auto": "여기, 가득 차면 페어링된 Studio",
        "on": "{host}에서",
        "workshop": "Workshop에서 (기본은 네트워크 없음)",
        "saved": "저장했습니다. 에이전트가 따로 지정하지 않으면 새 샌드박스는 그곳에 만들어집니다."
      },
      "network": {
        "label": "네트워크",
        "none": "네트워크 없음",
        "internet": "Studio 프록시를 통한 인터넷",
        "workshop": "네트워크 켜짐 (프록시 없음: LAN에 닿음)",
        "workshopNote": "Workshop에서는 프로필에서 켜기 전까지 네트워크가 꺼져 있고, Studio용 Workshop 한도도 허용해야 합니다 (WORKSHOP_LIMITS_HERMES에 network=on). Workshop에는 프록시가 없어서 네트워크가 켜진 샌드박스는 LAN에 닿을 수 있습니다."
      },
      "kind": {
        "label": "종류",
        "container": "컨테이너",
        "vm": "MicroVM (sbx)",
        "vmMissing": "여기서는 MicroVM을 쓸 수 없습니다: {reason}"
      },
      "agents": {
        "title": "에이전트는 샌드박스에서 작업",
        "intro": "Hermes 프로필에 켜면 모델이 실행하는 모든 명령(터미널, 코드, 파일 도구)이 이 컴퓨터가 아닌 일회용 샌드박스에서 실행됩니다. Studio는 그곳에서 Hermes의 확인을 건너뛰므로 auto와 yolo 실행도 안전합니다. 경계는 샌드박스입니다.",
        "toggle": "{profile} 샌드박스에서 작업",
        "inSandbox": "샌드박스 안",
        "onHost": "호스트에서 ({backend})",
        "on": "{profile}은(는) 이제 샌드박스에서 작업합니다. 열린 채팅은 다시 시작할 때까지 이전 터미널을 씁니다.",
        "off": "{profile}은(는) 다시 호스트에서 명령을 실행합니다.",
        "every": "모든 프로필",
        "allOn": "모든 프로필에 켜기",
        "newChats": "새 프로필은 꺼진 상태로 시작합니다. 여기서 켜세요.",
        "saveFailed": "저장하지 못했습니다: {error}",
        "keep": "보관 기간",
        "keepDays": "{n}일",
        "keepNote": "채팅마다 자기 샌드박스가 있습니다. 채팅이 쉬는 동안 일시 정지되고 다음 명령에서 다시 시작됩니다. 마지막 명령 후 이 기간이 지나면 삭제되며, /work는 먼저 저장되어 그 채팅의 다음 샌드박스로 돌아옵니다."
      },
      "lend": {
        "label": "샌드박스 빌려주기",
        "max": "동시에 {n}개",
        "maxLabel": "그 Studio가 여기서 동시에 실행할 수 있는 샌드박스 수"
      },
      "state": {
        "exited": "일시 정지됨",
        "paused": "일시 정지됨"
      },
      "history": {
        "title": "기록",
        "intro": "각 샌드박스에 일어난 일. 삭제된 뒤에도 남습니다.",
        "show": "기록 보기",
        "hide": "기록 숨기기",
        "empty": "아직 아무 일도 없습니다.",
        "events": {
          "created": "생성됨",
          "resumed": "다시 시작됨",
          "paused": "일시 정지됨",
          "exec": "실행",
          "saved": "/work 저장됨",
          "not_saved": "/work 저장 안 됨",
          "restored": "/work 복원됨",
          "removed": "삭제됨"
        }
      }
    }
  },
  "zh": {
    "sandbox": {
      "title": "沙盒",
      "intro": "代理在干净环境中试验用的一次性 Linux 容器：安装软件、其他发行版、不可信代码。到时间后自动删除。",
      "empty": "现在没有沙盒。需要干净或不同的系统时，代理会用沙盒工具创建。",
      "expires": "将于 {time} 删除",
      "internet": "联网",
      "offline": "无网络",
      "remove": "删除",
      "removeConfirm": "删除此沙盒及其中所有内容？",
      "loadFailed": "无法加载沙盒：{error}。请确认 Docker 可访问，然后点击刷新。",
      "refresh": "刷新",
      "removed": "沙盒已删除",
      "removeFailed": "无法删除沙盒：{error}",
      "net": {
        "title": "沙盒的互联网",
        "intro": "联网的沙盒无法直接访问你的局域网或互联网。它们唯一的出口是 Studio 的代理，代理会检查每个站点并记录每次请求。",
        "mode": "允许哪些站点",
        "allowlist": "只允许列表中的站点",
        "blocklist": "除屏蔽列表外的所有站点",
        "log": "所有公共站点（仅记录）",
        "allow": "允许的站点，每行一个，包括其子域名。",
        "block": "屏蔽的站点，每行一个",
        "save": "保存规则",
        "saved": "规则已保存，运行中的沙盒立即生效。",
        "saveFailed": "无法保存规则：{error}",
        "calls": "最近的请求",
        "onlyBlocked": "只看被拒绝的请求",
        "noCalls": "还没有请求。",
        "allowed": "允许",
        "refused": "拒绝",
        "lanNote": "局域网和其他私有地址始终被拒绝，即使在仅记录模式下也是如此。",
        "loadFailed": "无法加载请求：{error}。请检查 Docker 是否可以访问。",
        "reset": "使用默认列表"
      },
      "extraSites": "此沙盒额外允许：{hosts}",
      "hostDown": "{host} 没有响应：{error}",
      "lent": "借给了配对的 Studio",
      "where": {
        "title": "新沙盒放在哪里",
        "label": "位置",
        "here": "这个 Studio",
        "auto": "这里，满了就用配对的 Studio",
        "on": "在 {host}",
        "workshop": "在 Workshop（默认无网络）",
        "saved": "已保存。除非智能体另行指定，新沙盒都放在那里。"
      },
      "network": {
        "label": "网络",
        "none": "无网络",
        "internet": "通过 Studio 代理上网",
        "workshop": "开启网络（无代理：可访问你的局域网）",
        "workshopNote": "在 Workshop 上，除非你为某个配置开启，否则网络是关闭的，并且 Workshop 给 Studio 的限制也必须允许（WORKSHOP_LIMITS_HERMES 中 network=on）。Workshop 没有代理，所以开启网络的沙箱可以访问你的局域网。"
      },
      "kind": {
        "label": "类型",
        "container": "容器",
        "vm": "MicroVM (sbx)",
        "vmMissing": "这里不能用 MicroVM：{reason}"
      },
      "agents": {
        "title": "智能体在沙盒里工作",
        "intro": "为 Hermes 配置文件打开后，模型运行的每条命令（终端、代码、文件工具）都在一次性沙盒里运行，而不是在这台机器上。Studio 在那里跳过 Hermes 的确认，所以 auto 和 yolo 也安全：边界就是沙盒。",
        "toggle": "{profile} 在沙盒里工作",
        "inSandbox": "在沙盒里",
        "onHost": "在主机上（{backend}）",
        "on": "{profile} 现在在沙盒里工作。已打开的聊天在重启前仍用旧终端。",
        "off": "{profile} 重新在主机上运行命令。",
        "every": "所有配置文件",
        "allOn": "为所有配置文件打开",
        "newChats": "新配置文件默认关闭：在这里打开。",
        "saveFailed": "无法保存：{error}",
        "keep": "保留",
        "keepDays": "{n} 天",
        "keepNote": "每个对话有自己的沙箱。对话空闲时暂停，下一条命令时再启动。最后一条命令之后过了这段时间就删除；/work 会先保存，并在该对话的下一个沙箱中恢复。"
      },
      "lend": {
        "label": "借出沙盒",
        "max": "同时 {n} 个",
        "maxLabel": "那个 Studio 在这里同时能运行的沙盒数"
      },
      "state": {
        "exited": "已暂停",
        "paused": "已暂停"
      },
      "history": {
        "title": "历史",
        "intro": "每个沙箱发生了什么，删除后仍保留。",
        "show": "显示历史",
        "hide": "隐藏历史",
        "empty": "还没有发生任何事。",
        "events": {
          "created": "已创建",
          "resumed": "已重新启动",
          "paused": "已暂停",
          "exec": "运行",
          "saved": "/work 已保存",
          "not_saved": "/work 未保存",
          "restored": "/work 已恢复",
          "removed": "已删除"
        }
      }
    }
  },
  "zh-TW": {
    "sandbox": {
      "title": "沙盒",
      "intro": "代理在乾淨環境中試驗用的一次性 Linux 容器：安裝軟體、其他發行版、不可信程式碼。時間到後自動刪除。",
      "empty": "目前沒有沙盒。需要乾淨或不同的系統時，代理會用沙盒工具建立。",
      "expires": "將於 {time} 刪除",
      "internet": "連網",
      "offline": "無網路",
      "remove": "刪除",
      "removeConfirm": "刪除此沙盒及其中所有內容？",
      "loadFailed": "無法載入沙盒：{error}。請確認 Docker 可存取，然後點擊重新整理。",
      "refresh": "重新整理",
      "removed": "沙盒已刪除",
      "removeFailed": "無法刪除沙盒：{error}",
      "net": {
        "title": "沙盒的網際網路",
        "intro": "連網的沙盒無法直接連到你的區域網路或網際網路。唯一的出口是 Studio 的代理，代理會檢查每個網站並記錄每次請求。",
        "mode": "允許哪些網站",
        "allowlist": "只允許清單中的網站",
        "blocklist": "封鎖清單以外的所有網站",
        "log": "所有公開網站（僅記錄）",
        "allow": "允許的網站，每行一個，包含其子網域。",
        "block": "封鎖的網站，每行一個",
        "save": "儲存規則",
        "saved": "規則已儲存，執行中的沙盒立即套用。",
        "saveFailed": "無法儲存規則：{error}",
        "calls": "最近的請求",
        "onlyBlocked": "只看被拒絕的請求",
        "noCalls": "還沒有請求。",
        "allowed": "允許",
        "refused": "拒絕",
        "lanNote": "區域網路和其他私有位址一律拒絕，即使在僅記錄模式下也一樣。",
        "loadFailed": "無法載入請求：{error}。請確認可以連到 Docker。",
        "reset": "使用預設清單"
      },
      "extraSites": "此沙盒額外允許：{hosts}",
      "hostDown": "{host} 沒有回應：{error}",
      "lent": "借給了配對的 Studio",
      "where": {
        "title": "新沙盒放在哪裡",
        "label": "位置",
        "here": "這個 Studio",
        "auto": "這裡，滿了就用配對的 Studio",
        "on": "在 {host}",
        "workshop": "在 Workshop（預設無網路）",
        "saved": "已儲存。除非智慧體另行指定，新沙盒都放在那裡。"
      },
      "network": {
        "label": "網路",
        "none": "無網路",
        "internet": "透過 Studio 代理上網",
        "workshop": "開啟網路（無代理：可連到你的區域網路）",
        "workshopNote": "在 Workshop 上，除非你為某個設定檔開啟，否則網路是關閉的，而且 Workshop 給 Studio 的限制也必須允許（WORKSHOP_LIMITS_HERMES 中 network=on）。Workshop 沒有代理，所以開啟網路的沙箱可以連到你的區域網路。"
      },
      "kind": {
        "label": "類型",
        "container": "容器",
        "vm": "MicroVM (sbx)",
        "vmMissing": "這裡不能用 MicroVM：{reason}"
      },
      "agents": {
        "title": "智慧體在沙盒裡工作",
        "intro": "為 Hermes 設定檔開啟後，模型執行的每條指令（終端機、程式碼、檔案工具）都在一次性沙盒裡執行，而不是在這台機器上。Studio 在那裡略過 Hermes 的確認，所以 auto 和 yolo 也安全：邊界就是沙盒。",
        "toggle": "{profile} 在沙盒裡工作",
        "inSandbox": "在沙盒裡",
        "onHost": "在主機上（{backend}）",
        "on": "{profile} 現在在沙盒裡工作。已開啟的聊天在重啟前仍用舊終端機。",
        "off": "{profile} 重新在主機上執行指令。",
        "every": "所有設定檔",
        "allOn": "為所有設定檔開啟",
        "newChats": "新設定檔預設關閉：在這裡開啟。",
        "saveFailed": "無法儲存：{error}",
        "keep": "保留",
        "keepDays": "{n} 天",
        "keepNote": "每個對話有自己的沙箱。對話閒置時暫停，下一個指令時再啟動。最後一個指令之後過了這段時間就刪除；/work 會先儲存，並在該對話的下一個沙箱中還原。"
      },
      "lend": {
        "label": "借出沙盒",
        "max": "同時 {n} 個",
        "maxLabel": "那個 Studio 在這裡同時能執行的沙盒數"
      },
      "state": {
        "exited": "已暫停",
        "paused": "已暫停"
      },
      "history": {
        "title": "歷史",
        "intro": "每個沙箱發生了什麼，刪除後仍保留。",
        "show": "顯示歷史",
        "hide": "隱藏歷史",
        "empty": "還沒有發生任何事。",
        "events": {
          "created": "已建立",
          "resumed": "已重新啟動",
          "paused": "已暫停",
          "exec": "執行",
          "saved": "/work 已儲存",
          "not_saved": "/work 未儲存",
          "restored": "/work 已還原",
          "removed": "已刪除"
        }
      }
    }
  }
}
