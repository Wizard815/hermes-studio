/** The New project form's repo list, folder browser and Lite model list (docs/projects.md); one entry per locale. */
type Entry = {
  pickRepo: string
  noAccounts: string
  reposFailed: string
  repoLink: string
  browse: string
  hideBrowse: string
}

const entry = (pickRepo: string, noAccounts: string, reposFailed: string, repoLink: string, browse: string, hideBrowse: string): Entry => ({ pickRepo, noAccounts, reposFailed, repoLink, browse, hideBrowse })

const entries: Record<string, Entry> = {
  en: entry('Pick a repo from your accounts', 'No GitHub or forge account is signed in on Studio, so there is nothing to list. Paste a link below.', '{name}: {error}', 'Or paste a repo link', 'Browse', 'Close browser'),
  zh: entry('从你的账户中选择仓库', 'Studio 未登录 GitHub 或 Forge 账户，没有可列出的仓库。请在下方粘贴链接。', '{name}：{error}', '或粘贴仓库链接', '浏览', '关闭浏览'),
  'zh-TW': entry('從你的帳戶中選擇儲存庫', 'Studio 未登入 GitHub 或 Forge 帳戶，沒有可列出的儲存庫。請在下方貼上連結。', '{name}：{error}', '或貼上儲存庫連結', '瀏覽', '關閉瀏覽'),
  ja: entry('アカウントからリポジトリを選ぶ', 'Studio は GitHub にも Forge にもサインインしていないため、一覧がありません。下にリンクを貼ってください。', '{name}: {error}', 'またはリポジトリのリンクを貼る', '参照', '参照を閉じる'),
  ko: entry('계정에서 저장소 선택', 'Studio에 로그인한 GitHub 또는 Forge 계정이 없어 목록이 없습니다. 아래에 링크를 붙여 넣으세요.', '{name}: {error}', '또는 저장소 링크 붙여넣기', '찾아보기', '찾아보기 닫기'),
  fr: entry('Choisir un dépôt de vos comptes', 'Studio n\'est connecté à aucun compte GitHub ou Forge : rien à lister. Collez un lien ci-dessous.', '{name} : {error}', 'Ou collez le lien d\'un dépôt', 'Parcourir', 'Fermer le navigateur'),
  es: entry('Elige un repositorio de tus cuentas', 'Studio no ha iniciado sesión en GitHub ni en el forge, así que no hay nada que listar. Pega un enlace abajo.', '{name}: {error}', 'O pega el enlace de un repositorio', 'Examinar', 'Cerrar explorador'),
  de: entry('Repository aus deinen Konten wählen', 'Studio ist bei keinem GitHub- oder Forge-Konto angemeldet, daher gibt es nichts aufzulisten. Füge unten einen Link ein.', '{name}: {error}', 'Oder Repository-Link einfügen', 'Durchsuchen', 'Browser schließen'),
  pt: entry('Escolha um repositório das suas contas', 'O Studio não está conectado ao GitHub nem ao forge, então não há o que listar. Cole um link abaixo.', '{name}: {error}', 'Ou cole o link de um repositório', 'Procurar', 'Fechar navegador'),
  ru: entry('Выбрать репозиторий из ваших аккаунтов', 'Studio не вошла ни в GitHub, ни в Forge, поэтому список пуст. Вставьте ссылку ниже.', '{name}: {error}', 'Или вставьте ссылку на репозиторий', 'Обзор', 'Закрыть обзор'),
  tr: entry('Hesaplarından bir depo seç', 'Studio hiçbir GitHub veya Forge hesabında oturum açmamış, listelenecek depo yok. Aşağıya bağlantı yapıştır.', '{name}: {error}', 'Veya depo bağlantısı yapıştır', 'Gözat', 'Gözatmayı kapat'),
  ar: entry('اختر مستودعًا من حساباتك', 'لم يسجّل Studio الدخول إلى GitHub أو Forge، فلا توجد قائمة. ألصق رابطًا أدناه.', '{name}: {error}', 'أو ألصق رابط مستودع', 'استعراض', 'إغلاق الاستعراض'),
}

export const projectPickerMessages = Object.fromEntries(
  Object.entries(entries).map(([locale, projectPicker]) => [locale, { projectPicker }]),
) as Record<string, { projectPicker: Entry }>
