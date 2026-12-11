import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore'
import {
  FacebookAuthProvider,
  GithubAuthProvider,
  GoogleAuthProvider,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  signInWithPopup,
  type ConfirmationResult,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
} from 'firebase/auth'
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  Bookmark,
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clock3,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  Globe2,
  LayoutDashboard,
  Link2,
  LockKeyhole,
  LogOut,
  Mail,
  MoreHorizontal,
  Moon,
  Newspaper,
  Pencil,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  StickyNote,
  Trash2,
  Upload,
  X,
  RotateCcw,
  Tag,
} from 'lucide-react'
import { auth, db, isFirebaseConfigured, type User } from './firebase'
import { isSupabaseConfigured, supabase, supabaseAttachmentBucket } from './supabase'
import './App.css'

// Shared data types for journal pages, research projects, notes, and clippings.
type RecordKind = 'journal' | 'case' | 'note' | 'article'
type Page = 'overview' | 'journal' | 'cases' | 'articles' | 'pinned' | 'calendar' | 'trash' | 'settings'
type PublicPage = 'home' | 'journal' | 'research' | 'articles'

// Resolve the selected public information page from the URL fragment.
function publicPageFromHash(): PublicPage {
  const hash = typeof window === 'undefined' ? '' : window.location.hash.slice(1)
  return hash === 'journal' || hash === 'research' || hash === 'articles' ? hash : 'home'
}

interface WorkspaceRecord {
  id: string
  type: RecordKind
  title: string
  body: string
  caseId: string | null
  sourceUrl: string | null
  publication?: string | null
  publishedAt?: string | null
  keyTakeaway?: string | null
  bodyHtml?: string | null
  attachment: WorkspaceAttachment | null
  createdAt?: Timestamp
  updatedAt?: Timestamp
  deletedAt?: Timestamp | null
  pinned?: boolean
  tags?: string[]
  stickyNotes?: WorkspaceStickyNote[]
  stickers?: string[]
}

interface WorkspaceStickyNote {
  id: string
  text: string
  color: string
  position?: {
    x: number
    y: number
  }
  size?: {
    width: number
    height: number
  }
}

interface WorkspaceAttachment {
  name: string
  url: string
  contentType: string
  external?: boolean
  provider?: 'supabase'
  path?: string
}

interface RecordDraft {
  type: RecordKind
  title: string
  body: string
  bodyHtml: string
  caseId: string
  sourceUrl: string
  publication: string
  publishedAt: string
  keyTakeaway: string
  stickyNotes: WorkspaceStickyNote[]
  stickers: string[]
  file: File | null
  attachmentLink: string
  existingAttachment: WorkspaceAttachment | null
  removeAttachment: boolean
  tags: string[]
}

const kindLabels: Record<RecordKind, string> = {
  journal: 'Journal entry',
  case: 'Research project',
  note: 'Case note',
  article: 'Newspaper article',
}

type Theme = 'dark' | 'light'

// Reusable light/dark switch used by both public and signed-in screens.
function ThemeToggle({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
  const nextTheme = theme === 'dark' ? 'light' : 'dark'
  const Icon = theme === 'dark' ? Sun : Moon
  return (
    <button className="theme-toggle icon-button" type="button" onClick={onToggle} aria-label={`Switch to ${nextTheme} mode`} title={`Switch to ${nextTheme} mode`}>
      <Icon size={17} />
    </button>
  )
}

// Convert SDK and unknown errors into messages that can be shown in the UI.
function messageFrom(error: unknown) {
  if (!(error instanceof Error)) return 'Something went wrong. Please try again.'

  if (
    typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === 'storage/unknown'
    && 'customData' in error
    && typeof error.customData === 'object'
    && error.customData !== null
    && 'serverResponse' in error.customData
    && typeof error.customData.serverResponse === 'string'
    && error.customData.serverResponse.trim()
  ) {
    return `${error.message} Server response: ${error.customData.serverResponse.slice(0, 500)}`
  }

  return error.message
}

// Shared formatting helpers keep record sorting, tags, and dates consistent.
function recordDate(record: WorkspaceRecord) {
  return record.createdAt?.toDate() ?? new Date()
}

function dateKey(date: Date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function parseTags(value: string) {
  const seen = new Set<string>()
  return value.split(',')
    .map((tag) => tag.trim())
    .filter((tag) => {
      const key = tag.toLocaleLowerCase()
      if (!key || seen.has(key)) return false
      seen.add(key)
      return true
    })
}

// Small prompt set used to suggest a daily journal topic.
const dailyPrompts = [
  'What felt easier today than it did a little while ago?',
  'What small detail would you like to remember from today?',
  'What question has been following you around lately?',
  'What gave you energy today, and what took it away?',
  'What is one thing you learned about yourself this week?',
  'What would you like to make more room for tomorrow?',
  'When did you feel most present today?',
]

// Shared constants and browser helpers used by the workspace components.
const EMPTY_RECORDS: WorkspaceRecord[] = []
const RichTextEditor = lazy(() => import('./RichTextEditor'))
const RichTextViewer = lazy(() => import('./RichTextEditor').then((module) => ({ default: module.RichTextViewer })))
const stickerOptions = ['✨', '⭐', '🌿', '📌', '💡', '❤️']
const stickyNoteColors = ['#fff0ae', '#f8d3df', '#cfe6f5', '#d8edcf']

// Format dates and trigger browser downloads without a server endpoint.
function formatDate(date: Date, options?: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('en', options ?? {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date)
}

function downloadFile(contents: string, mimeType: string, filename: string) {
  const url = URL.createObjectURL(new Blob([contents], { type: mimeType }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function initials(user: User, displayName?: string) {
  return (displayName || user.displayName || user.email || 'Me')
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('')
}

// Delegate password recovery to Firebase's secure email-link flow.
async function sendResetEmail(email: string) {
  if (!auth) throw new Error('Firebase Authentication is not configured.')
  await sendPasswordResetEmail(auth, email)
}

// Signed-out landing, account forms, password reset, and contact-draft UI.
function AuthScreen({ theme, onToggleTheme }: { theme: Theme; onToggleTheme: () => void }) {
  const [publicPage, setPublicPage] = useState<PublicPage>(publicPageFromHash)
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [authOpen, setAuthOpen] = useState(false)
  const [termsAccepted, setTermsAccepted] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [resetBusy, setResetBusy] = useState(false)
  const [resetError, setResetError] = useState('')
  const [resetMessage, setResetMessage] = useState('')
  const [providerBusy, setProviderBusy] = useState<'google' | 'github' | 'facebook' | 'phone' | null>(null)
  const [phoneNumber, setPhoneNumber] = useState('')
  const [phoneCode, setPhoneCode] = useState('')
  const [phoneStep, setPhoneStep] = useState<'idle' | 'number' | 'code'>('idle')
  const phoneConfirmation = useRef<ConfirmationResult | null>(null)
  const phoneVerifier = useRef<RecaptchaVerifier | null>(null)
  const [contactName, setContactName] = useState('')
  const [contactEmail, setContactEmail] = useState('')
  const [contactMessage, setContactMessage] = useState('')
  const [contactStatus, setContactStatus] = useState('')
  const [landingMenuOpen, setLandingMenuOpen] = useState(false)

  useEffect(() => {
    if (!landingMenuOpen) return

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setLandingMenuOpen(false)
    }

    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [landingMenuOpen])

  // Keep the public hash route and the page's scroll position in sync.
  useEffect(() => {
    const handleHashChange = () => setPublicPage(publicPageFromHash())
    window.addEventListener('hashchange', handleHashChange)
    return () => window.removeEventListener('hashchange', handleHashChange)
  }, [])

  useEffect(() => {
    const anchor = window.location.hash.slice(1)
    if (publicPage === 'home' && anchor && anchor !== 'top') {
      window.requestAnimationFrame(() => document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
      return
    }
    window.scrollTo({ top: 0, behavior: 'auto' })
  }, [publicPage])

  // Switch between the login/register dialog and prepare its feedback state.
  function openAuth(nextMode: 'login' | 'register') {
    setMode(nextMode)
    setError('')
    setAuthOpen(true)
  }

  // Send a Firebase reset email from the signed-out login form.
  async function requestPasswordReset() {
    setResetError('')
    setResetMessage('')
    if (!email.trim()) {
      setResetError('Enter your email address above first.')
      return
    }

    setResetBusy(true)
    try {
      await sendResetEmail(email.trim())
      setResetMessage('If an account exists for this email, a secure reset link is on its way.')
    } catch (caught) {
      setResetError(messageFrom(caught))
    } finally {
      setResetBusy(false)
    }
  }

  // Validate and submit the Firebase sign-in or account-creation form.
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (!auth) {
      setError('Firebase is not configured. Add your project settings to the .env file.')
      return
    }

    setBusy(true)
    try {
      if (mode === 'register') {
        const credential = await createUserWithEmailAndPassword(auth, email, password)
        if (name.trim()) await updateProfile(credential.user, { displayName: name.trim() })
      } else {
        await signInWithEmailAndPassword(auth, email, password)
      }
    } catch (caught) {
      setError(messageFrom(caught))
    } finally {
      setBusy(false)
    }
  }

  async function signInWithProvider(provider: 'google' | 'github' | 'facebook') {
    setError('')
    if (!auth) {
      setError('Firebase is not configured. Add your project settings to the .env file.')
      return
    }
    if (mode === 'register' && !termsAccepted) {
      setError('Please accept the Terms and Conditions before creating an account.')
      return
    }

    const authProvider = provider === 'google'
      ? new GoogleAuthProvider()
      : provider === 'github'
        ? new GithubAuthProvider()
        : new FacebookAuthProvider()
    if (provider === 'google') authProvider.addScope('email')
    if (provider === 'github') authProvider.addScope('read:user')
    if (provider === 'facebook') authProvider.addScope('email')

    setProviderBusy(provider)
    try {
      await signInWithPopup(auth, authProvider)
    } catch (caught) {
      setError(messageFrom(caught))
    } finally {
      setProviderBusy(null)
    }
  }

  async function sendPhoneCode() {
    setError('')
    if (!auth) {
      setError('Firebase is not configured. Add your project settings to the .env file.')
      return
    }
    if (mode === 'register' && !termsAccepted) {
      setError('Please accept the Terms and Conditions before creating an account.')
      return
    }

    const normalizedPhone = phoneNumber.trim()
    if (!normalizedPhone.startsWith('+') || normalizedPhone.length < 8) {
      setError('Enter your phone number in international format, for example +1 202 555 0125.')
      return
    }

    setProviderBusy('phone')
    try {
      phoneVerifier.current?.clear()
      phoneVerifier.current = new RecaptchaVerifier(auth, 'phone-recaptcha', {
        size: 'invisible',
        callback: () => undefined,
        'expired-callback': () => setError('The phone verification challenge expired. Try again.'),
      })
      const confirmation = await signInWithPhoneNumber(auth, normalizedPhone, phoneVerifier.current)
      phoneConfirmation.current = confirmation
      setPhoneStep('code')
    } catch (caught) {
      phoneVerifier.current?.clear()
      phoneVerifier.current = null
      setError(messageFrom(caught))
    } finally {
      setProviderBusy(null)
    }
  }

  async function verifyPhoneCode() {
    setError('')
    if (!phoneConfirmation.current) {
      setError('Request a new verification code first.')
      return
    }
    if (!phoneCode.trim()) {
      setError('Enter the 6-digit verification code.')
      return
    }

    setProviderBusy('phone')
    try {
      await phoneConfirmation.current.confirm(phoneCode.trim())
      phoneConfirmation.current = null
      setPhoneStep('idle')
    } catch (caught) {
      setError(messageFrom(caught))
    } finally {
      setProviderBusy(null)
    }
  }

  // Open a prefilled Gmail draft for the visitor to review and send.
  function openContactDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const subject = `Shanlog question from ${contactName.trim()}`
    const body = `Name: ${contactName.trim()}\nReply email: ${contactEmail.trim()}\n\n${contactMessage.trim()}`
    const query = new URLSearchParams({
      view: 'cm',
      fs: '1',
      to: 'gujaranshravan@gmail.com',
      su: subject,
      body,
    })
    window.open(`https://mail.google.com/mail/?${query.toString()}`, '_blank', 'noopener,noreferrer')
    setContactStatus('Gmail should open with a prefilled draft. If it does not, use the email link above. Review the message and press Send in Gmail to deliver it.')
  }

  return (
    <main className="landing-page" id="top">
      <header className="landing-header">
        <a className="landing-brand" href="#top" aria-label="Shanlog home">
          <span className="brand-mark"><BookOpen size={19} /></span>
          <span>shanlog<small>A PRIVATE DESK FOR YOUR THOUGHTS</small></span>
        </a>
        <nav className={`landing-nav${landingMenuOpen ? ' landing-nav-open' : ''}`} aria-label="Explore Shanlog">
          <a href="#journal" onClick={() => setLandingMenuOpen(false)}>Journal</a>
          <a href="#research" onClick={() => setLandingMenuOpen(false)}>Research</a>
          <a href="#articles" onClick={() => setLandingMenuOpen(false)}>Articles</a>
          <a href="#features" onClick={() => setLandingMenuOpen(false)}>Features</a>
          <a href="#contact" onClick={() => setLandingMenuOpen(false)}>Contact</a>
          <a href="#terms" onClick={() => setLandingMenuOpen(false)}>Terms</a>
        </nav>
        <div className="landing-header-actions">
          <ThemeToggle theme={theme} onToggle={onToggleTheme} />
          <button className="landing-signin" type="button" onClick={() => openAuth('login')}>Sign in</button>
          <button className="button button-primary landing-header-cta" type="button" onClick={() => openAuth('register')}>Create account <ArrowUpRight size={15} /></button>
          <button
            className={`landing-mobile-menu${landingMenuOpen ? ' is-open' : ''}`}
            type="button"
            aria-label={landingMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={landingMenuOpen}
            onClick={() => setLandingMenuOpen((open) => !open)}
          >
            <span aria-hidden="true"><span /><span /><span /></span>
          </button>
        </div>
      </header>

      {publicPage === 'home' ? (
      <>
      <section className="landing-hero">
        <div className="landing-hero-copy">
          <span className="landing-eyebrow"><span className="eyebrow-dot" /> A CALMER PLACE TO COLLECT YOUR THOUGHTS</span>
          <h1>Your days, ideas,<br />and <em>next questions.</em></h1>
          <p>Shanlog brings your journal, research, and the articles you want to remember into one thoughtful, private workspace.</p>
          <div className="landing-hero-actions">
            <button className="button button-primary landing-main-cta" type="button" onClick={() => openAuth('register')}>Make your private desk <ArrowUpRight size={16} /></button>
            <a className="landing-secondary-link" href="#workspaces">Take a look around <ArrowDownLeft size={15} /></a>
          </div>
          <div className="landing-trust-line"><ShieldCheck size={16} /><span>Your notes stay in your account</span><span className="landing-trust-divider" /><span>No public profiles or feeds</span></div>
        </div>
        <div className="landing-hero-art" aria-hidden="true">
          <div className="landing-art-glow" />
          <div className="landing-art-sidebar">
            <span className="landing-art-brand"><span className="brand-mark"><BookOpen size={15} /></span> shanlog</span>
            <span className="landing-art-menu landing-art-selected"><BookOpen size={13} /> Daily journal</span>
            <span className="landing-art-menu"><FolderOpen size={13} /> Research work</span>
            <span className="landing-art-menu"><Newspaper size={13} /> Articles</span>
            <span className="landing-art-sidebar-label">YOUR SPACE</span>
            <span className="landing-art-menu"><StickyNote size={13} /> Field notes</span>
          </div>
          <div className="landing-art-page">
            <div className="landing-art-topline"><span>PERSONAL NOTEBOOK</span><span>VOL. 01</span></div>
            <span className="landing-art-date">A PAGE FOR TODAY</span>
            <h2>Small things<br />worth keeping.</h2>
            <p>Ideas in progress, details from the day, and questions I want to follow.</p>
            <div className="landing-art-lines"><span /><span /><span /></div>
            <div className="landing-art-note"><Sparkles size={14} /><span>A thought to come back to</span></div>
          </div>
          <div className="landing-art-sticker" aria-hidden="true">✦</div>
          <div className="landing-art-caption"><span /> YOUR OWN LITTLE CORNER</div>
        </div>
      </section>

      <section className="landing-workspaces landing-section" id="workspaces">
        <div className="landing-section-heading">
          <span className="landing-eyebrow">THREE SPACES, ONE DESK</span>
          <h2>Give every kind of thought<br />a place to land.</h2>
          <p>Move between your personal pages, ongoing questions, and the stories that stay with you.</p>
        </div>
        <div className="landing-workspace-grid">
          <article className="landing-workspace-card landing-journal-card">
            <span className="landing-card-icon"><BookOpen size={19} /></span>
            <span className="landing-card-kicker">FOR YOUR EVERYDAY</span>
            <h3>Daily journal</h3>
            <p>Keep a record of the days in your own words. Write freely, format your pages, and pin the moments you want to revisit.</p>
            <a href="#journal">Learn about Journal <ArrowUpRight size={14} /></a>
          </article>
          <article className="landing-workspace-card landing-research-card">
            <span className="landing-card-icon"><FolderOpen size={19} /></span>
            <span className="landing-card-kicker">FOR THE QUESTIONS YOU FOLLOW</span>
            <h3>Research work</h3>
            <p>Gather a question, its background, and related notes together. Keep the trail easy to find as your thinking grows.</p>
            <a href="#research">Learn about Research <ArrowUpRight size={14} /></a>
          </article>
          <article className="landing-workspace-card landing-articles-card">
            <span className="landing-card-icon"><Newspaper size={19} /></span>
            <span className="landing-card-kicker">FOR STORIES THAT STAY WITH YOU</span>
            <h3>Newspaper articles</h3>
            <p>Save a clipping with its image, publication details, source, and the key takeaway you want to remember.</p>
            <a href="#articles">Learn about Articles <ArrowUpRight size={14} /></a>
          </article>
        </div>
      </section>

      <section className="landing-features landing-section" id="features">
        <div className="landing-feature-intro">
          <span className="landing-eyebrow">MADE FOR THE WAY YOU THINK</span>
          <h2>More than a blank page.<br /><em>Still yours to shape.</em></h2>
          <p>Shanlog gives your writing a little structure without getting in the way of what you want to say.</p>
          <button className="landing-feature-cta" type="button" onClick={() => openAuth('register')}>Create your workspace <ArrowUpRight size={15} /></button>
        </div>
        <div className="landing-feature-list">
          <article><span><FileText size={17} /></span><div><h3>A book-like writing space</h3><p>Use headings, fonts, colors, highlights, and browser spelling suggestions.</p></div></article>
          <article><span><StickyNote size={17} /></span><div><h3>Little things that help</h3><p>Add sticky notes, stickers, tags, pins, and attachments to your pages.</p></div></article>
          <article><span><CalendarDays size={17} /></span><div><h3>Find your way back</h3><p>Browse by date, search your notes, restore from Trash, or export as PDF, Markdown, or JSON.</p></div></article>
        </div>
      </section>

      <section className="landing-privacy">
        <span className="landing-privacy-icon"><LockKeyhole size={21} /></span>
        <div><span className="landing-eyebrow">A PRIVATE WORKSPACE, NOT A PUBLIC FEED</span><h2>Your thoughts belong to your account.</h2><p>Your Shanlog records are associated with your signed-in account. Keep your sign-in secure, and export a copy when you want your own backup.</p></div>
        <button className="button button-primary" type="button" onClick={() => openAuth('register')}>Make a workspace <ArrowUpRight size={15} /></button>
      </section>

      <section className="landing-contact landing-section" id="contact">
        <div className="landing-contact-copy">
          <span className="landing-eyebrow">QUESTIONS, IDEAS, OR FEEDBACK</span>
          <h2>Send a note our way.</h2>
          <p>We’d love to hear what you think about Shanlog. Add a reply address and your message; we’ll open a Gmail draft addressed to the Shanlog team.</p>
          <a className="landing-contact-address" href="mailto:gujaranshravan@gmail.com"><Mail size={15} /> gujaranshravan@gmail.com</a>
        </div>
        <form className="landing-contact-form" onSubmit={openContactDraft}>
          <label>Your name
            <input autoComplete="name" value={contactName} onChange={(event) => setContactName(event.target.value)} placeholder="How should we address you?" required maxLength={100} />
          </label>
          <label>Your email
            <input autoComplete="email" type="email" value={contactEmail} onChange={(event) => setContactEmail(event.target.value)} placeholder="Where can we reply?" required maxLength={254} />
          </label>
          <label>Your message
            <textarea value={contactMessage} onChange={(event) => setContactMessage(event.target.value)} placeholder="What would you like to ask?" required maxLength={4000} rows={4} />
          </label>
          <div className="landing-contact-submit">
            <button className="button button-primary" type="submit">Open Gmail draft <ArrowUpRight size={15} /></button>
            <span>Your message is not saved in Shanlog.</span>
          </div>
          {contactStatus && <p className="landing-contact-status" role="status">{contactStatus}</p>}
        </form>
      </section>

      <section className="landing-terms landing-section" id="terms">
        <div className="landing-terms-heading">
          <span className="landing-eyebrow">THE IMPORTANT DETAILS</span>
          <h2>Terms and conditions</h2>
          <p>Please read these terms before creating an account. By creating an account or using Shanlog, you agree to follow them.</p>
        </div>
        <div className="landing-terms-grid">
          <article><span>01</span><div><h3>Your account</h3><p>Provide accurate account information and keep your sign-in credentials secure. You are responsible for activity carried out through your account. Contact the account provider if you need to reset your password.</p></div></article>
          <article><span>02</span><div><h3>Your writing and uploads</h3><p>You keep ownership of the content you create. You allow Shanlog and its configured service providers to store and display that content only as needed to provide the workspace. Upload or link only material you have the right to use.</p></div></article>
          <article><span>03</span><div><h3>Fair and lawful use</h3><p>Do not use Shanlog to break the law, violate someone else’s rights, disrupt the service, or attempt to access another person’s account or data.</p></div></article>
          <article><span>04</span><div><h3>Storage and retention</h3><p>Workspace records use the configured Firebase services; uploaded attachments use Supabase Storage. Items in Trash may be permanently removed after 90 days. Cleanup runs when the app is open and syncing, so Trash is not a long-term backup.</p></div></article>
          <article><span>05</span><div><h3>Backups and availability</h3><p>Shanlog is provided as a writing and organization tool, not as guaranteed archival storage or an emergency service. Services may change or be unavailable. Export important work and keep your own backup.</p></div></article>
          <article><span>06</span><div><h3>Updates to these terms</h3><p>These terms may be updated as Shanlog changes. The current version will be shown on this page. Continued use after an update means you accept the revised terms.</p></div></article>
        </div>
        <p className="landing-terms-note">These are product terms for Shanlog and are not legal advice. Have them reviewed for your location before a public or commercial launch.</p>
      </section>
      </>
      ) : (
        <PublicWorkspacePage page={publicPage} onCreateAccount={() => openAuth('register')} />
      )}

      <footer className="landing-footer">
        <a className="landing-brand" href="#top"><span className="brand-mark"><BookOpen size={17} /></span><span>shanlog<small>MAKE ROOM FOR WHAT MATTERS</small></span></a>
        <span className="landing-footer-copy">A quieter place for your days, ideas, and questions.</span>
        <div><a href="#journal">Journal</a><a href="#research">Research</a><a href="#articles">Articles</a><a href="#contact">Contact</a><a href="#terms">Terms and conditions</a><button type="button" onClick={() => openAuth('login')}>Sign in</button></div>
      </footer>

      {authOpen && (
        <div className="auth-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setAuthOpen(false) }}>
          <section className="auth-dialog" role="dialog" aria-modal="true" aria-labelledby="auth-title">
            <button className="auth-dialog-close" type="button" aria-label="Close sign in" onClick={() => setAuthOpen(false)}><X size={18} /></button>
            <div className="auth-dialog-brand"><span className="brand-mark"><BookOpen size={17} /></span> shanlog</div>
            <div className="auth-heading">
              <span className="eyebrow">{mode === 'login' ? 'WELCOME BACK' : 'YOUR PRIVATE SPACE'}</span>
              <h2 id="auth-title">{mode === 'login' ? 'Your desk is ready.' : 'Make it your own.'}</h2>
              <p>{mode === 'login' ? 'Sign in to pick up where you left off.' : 'Create an account for your private workspace.'}</p>
            </div>
            {!isFirebaseConfigured && (
              <div className="setup-notice">
                <LockKeyhole size={17} />
                <span>Connect Firebase to enable accounts. Add your project values to <code>.env</code> — see the setup guide.</span>
              </div>
            )}
            {error && <div className="form-error" role="alert">{error}</div>}
            <div className="auth-provider-section">
              <div className="auth-provider-grid">
                <button className="auth-provider-button" type="button" disabled={!isFirebaseConfigured || providerBusy !== null} onClick={() => void signInWithProvider('google')}>
                  <span className="provider-mark provider-google">G</span>
                  {providerBusy === 'google' ? 'Connecting…' : 'Google'}
                </button>
                <button className="auth-provider-button" type="button" disabled={!isFirebaseConfigured || providerBusy !== null} onClick={() => void signInWithProvider('github')}>
                  <span className="provider-mark provider-github">GH</span>
                  {providerBusy === 'github' ? 'Connecting…' : 'GitHub'}
                </button>
                <button className="auth-provider-button" type="button" disabled={!isFirebaseConfigured || providerBusy !== null} onClick={() => void signInWithProvider('facebook')}>
                  <span className="provider-mark provider-facebook">f</span>
                  {providerBusy === 'facebook' ? 'Connecting…' : 'Facebook'}
                </button>
              </div>
              {phoneStep === 'idle' ? (
                <button className="auth-phone-button" type="button" disabled={!isFirebaseConfigured || providerBusy !== null} onClick={() => { setError(''); setPhoneStep('number') }}>
                  <span className="provider-mark provider-phone">#</span>
                  Continue with phone number
                </button>
              ) : (
                <div className="auth-phone-panel">
                  {phoneStep === 'number' ? (
                    <>
                      <label className="field-label">Phone number
                        <input type="tel" autoComplete="tel" value={phoneNumber} onChange={(event) => setPhoneNumber(event.target.value)} placeholder="+1 202 555 0125" />
                      </label>
                      <div className="auth-phone-actions">
                        <button className="button button-primary" type="button" disabled={providerBusy === 'phone'} onClick={() => void sendPhoneCode()}>
                          {providerBusy === 'phone' ? 'Sending…' : 'Send code'}
                        </button>
                        <button className="auth-provider-back" type="button" onClick={() => { phoneVerifier.current?.clear(); phoneVerifier.current = null; setPhoneStep('idle') }}>Back</button>
                      </div>
                    </>
                  ) : (
                    <>
                      <label className="field-label">Verification code
                        <input inputMode="numeric" autoComplete="one-time-code" value={phoneCode} onChange={(event) => setPhoneCode(event.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="6-digit code" />
                      </label>
                      <div className="auth-phone-actions">
                        <button className="button button-primary" type="button" disabled={providerBusy === 'phone'} onClick={() => void verifyPhoneCode()}>
                          {providerBusy === 'phone' ? 'Checking…' : 'Verify and sign in'}
                        </button>
                        <button className="auth-provider-back" type="button" onClick={() => { setPhoneCode(''); setPhoneStep('number') }}>Change number</button>
                      </div>
                    </>
                  )}
                  <div id="phone-recaptcha" />
                </div>
              )}
              <div className="auth-divider"><span>or use email</span></div>
            </div>
            <form onSubmit={submit} className="auth-form">
              {mode === 'register' && (
                <label className="field-label">Your name
                  <input autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="How should we address you?" required />
                </label>
              )}
              <label className="field-label">Email address
                <input autoComplete="email" type="email" value={email} onChange={(event) => { setEmail(event.target.value); setResetError(''); setResetMessage('') }} placeholder="you@example.com" required />
              </label>
              <label className="field-label">Password
                <input autoComplete={mode === 'login' ? 'current-password' : 'new-password'} type="password" minLength={6} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 6 characters" required />
              </label>
              {mode === 'register' && <label className="auth-terms-check"><input type="checkbox" checked={termsAccepted} onChange={(event) => setTermsAccepted(event.target.checked)} required /><span>I agree to the <a href="#terms" onClick={() => setAuthOpen(false)}>Terms and Conditions</a>.</span></label>}
              {mode === 'login' && (
                <div className="forgot-password-area">
                  <button className="auth-forgot-password" type="button" onClick={() => void requestPasswordReset()} disabled={resetBusy || !isFirebaseConfigured}>{resetBusy ? 'Sending reset link…' : 'Forgot password?'}</button>
                  {resetError && <div className="form-error" role="alert">{resetError}</div>}
                  {resetMessage && <p className="settings-success" role="status">{resetMessage}</p>}
                </div>
              )}
              <button className="button button-primary auth-submit" disabled={busy || !isFirebaseConfigured}>
                {busy ? 'One moment…' : mode === 'login' ? 'Sign in' : 'Create your account'}
                <ArrowUpRight size={17} />
              </button>
            </form>
            <p className="auth-switch">
              {mode === 'login' ? 'New to Shanlog?' : 'Already have a workspace?'}
              <button type="button" onClick={() => { const nextMode = mode === 'login' ? 'register' : 'login'; setMode(nextMode); setError('') }}>
                {mode === 'login' ? 'Create an account' : 'Sign in'}
              </button>
            </p>
            <div className="auth-privacy"><ShieldCheck size={15} /> Your notes are private to your account.</div>
          </section>
        </div>
      )}
    </main>
  )
}

// Render one focused public detail page for Journal, Research, or Articles.
function PublicWorkspacePage({ page, onCreateAccount }: { page: Exclude<PublicPage, 'home'>; onCreateAccount: () => void }) {
  const details: Record<Exclude<PublicPage, 'home'>, {
    eyebrow: string
    title: string
    emphasis: string
    intro: string
    image: string
    imageAlt: string
    imageCaption: string
    highlights: { title: string; description: string }[]
    steps: { title: string; description: string }[]
    closing: string
  }> = {
    journal: {
      eyebrow: 'YOUR DAILY JOURNAL',
      title: 'Make room for',
      emphasis: 'the everyday.',
      intro: 'A personal notebook for the details, feelings, and small moments you want to keep. Write a little or a lot, then return to your pages whenever you need them.',
      image: '/journal-workspace.svg',
      imageAlt: 'Illustration of an open journal page with a highlighted passage and a small note.',
      imageCaption: 'A PERSONAL PAGE, READY WHEN YOU ARE',
      highlights: [
        { title: 'Write in your own style', description: 'Use headings, bold text, fonts, colors, and highlights in the full-page, book-inspired editor.' },
        { title: 'Keep extra thoughts close', description: 'Attach a picture or PDF, add a sticky note, or decorate a page with a small sticker.' },
        { title: 'Find the page again', description: 'Use dates, search, tags, and pins to return to the moments you want to remember.' },
      ],
      steps: [
        { title: 'Start a page', description: 'Give an entry a title and begin with whatever is on your mind.' },
        { title: 'Make it yours', description: 'Format the writing, add a note or attachment, and save when you are ready.' },
        { title: 'Come back anytime', description: 'Edit your entry later, organize it with tags, or browse it in the calendar.' },
      ],
      closing: 'There is no perfect way to keep a journal. Start with one honest sentence.',
    },
    research: {
      eyebrow: 'YOUR RESEARCH WORKSPACE',
      title: 'Follow a question',
      emphasis: 'wherever it leads.',
      intro: 'Give an ongoing subject its own home. Keep the background, working notes, links, and useful details together so your research can grow without becoming hard to follow.',
      image: '/research-workspace.svg',
      imageAlt: 'Illustration of a research board with linked notes, a source card, and a central question.',
      imageCaption: 'ONE QUESTION, WITH ROOM TO GROW',
      highlights: [
        { title: 'One project, one clear thread', description: 'Create a research project for a topic and keep its summary separate from your other work.' },
        { title: 'Attach notes and sources', description: 'Add notes inside a project, include links or files, and use tags to group useful details.' },
        { title: 'See what needs attention', description: 'Search your projects, pin important work, and return to it from the workspace or calendar.' },
      ],
      steps: [
        { title: 'Name the inquiry', description: 'Start a project with a title and the background you already have.' },
        { title: 'Collect the details', description: 'Add related notes, links, documents, and key observations as you go.' },
        { title: 'Keep the trail useful', description: 'Edit notes whenever needed, search across them, and pin the project you are following.' },
      ],
      closing: 'Keep the question visible. Add the evidence and context as you find them.',
    },
    articles: {
      eyebrow: 'YOUR NEWSPAPER ARTICLES',
      title: 'Keep the stories',
      emphasis: 'that stay with you.',
      intro: 'Build a personal clipping file for the articles you want to revisit. Save an image or clipping alongside its publication details, source, and the idea you want to remember.',
      image: '/articles-workspace.svg',
      imageAlt: 'Illustration of a newspaper clipping saved with its publication date and key takeaway.',
      imageCaption: 'THE STORY, THE SOURCE, THE TAKEAWAY',
      highlights: [
        { title: 'Save the context', description: 'Record the newspaper or publication, publication date, source link, and key takeaway.' },
        { title: 'Keep the visual', description: 'Attach an article image or clipping, then add your own formatted notes and quotes.' },
        { title: 'Build a useful archive', description: 'Search, tag, pin, edit, and export saved articles alongside your other Shanlog records.' },
      ],
      steps: [
        { title: 'Add an article', description: 'Give the story a headline and enter the publication information you want to keep.' },
        { title: 'Save what matters', description: 'Attach an image or clipping, add its source, and note the main takeaway.' },
        { title: 'Make it easy to revisit', description: 'Use tags, pins, and search to find the article when it becomes useful again.' },
      ],
      closing: 'A good clipping keeps more than a headline: it keeps why the story mattered to you.',
    },
  }
  const detail = details[page]

  return (
    <div className={`landing-detail landing-detail-${page}`}>
      <section className="landing-detail-hero">
        <div className="landing-detail-copy">
          <a className="landing-breadcrumb" href="#workspaces"><ArrowLeft size={13} /> ALL WORKSPACES</a>
          <span className="landing-eyebrow">{detail.eyebrow}</span>
          <h1>{detail.title}<br /><em>{detail.emphasis}</em></h1>
          <p>{detail.intro}</p>
          <div className="landing-hero-actions">
            <button className="button button-primary landing-main-cta" type="button" onClick={onCreateAccount}>Get started <ArrowUpRight size={16} /></button>
            <a className="landing-secondary-link" href="#workspaces">Explore another space <ArrowDownLeft size={15} /></a>
          </div>
          <div className="landing-detail-promise"><ShieldCheck size={15} /><span>Your work stays in your signed-in workspace.</span></div>
        </div>
        <figure className="landing-detail-figure">
          <img src={detail.image} alt={detail.imageAlt} />
          <figcaption>{detail.imageCaption}</figcaption>
        </figure>
      </section>

      <section className="landing-detail-highlights">
        <div className="landing-detail-section-heading">
          <span className="landing-eyebrow">A LITTLE MORE ABOUT THIS SPACE</span>
          <h2>Thoughtful tools, without the clutter.</h2>
        </div>
        <div className="landing-detail-highlight-grid">
          {detail.highlights.map((highlight, index) => (
            <article key={highlight.title}>
              <span className="landing-detail-number">0{index + 1}</span>
              <h3>{highlight.title}</h3>
              <p>{highlight.description}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="landing-detail-steps">
        <div className="landing-detail-section-heading">
          <span className="landing-eyebrow">SIMPLE TO BEGIN</span>
          <h2>From first thought to saved page.</h2>
        </div>
        <ol>
          {detail.steps.map((step, index) => (
            <li key={step.title}>
              <span>0{index + 1}</span>
              <div><h3>{step.title}</h3><p>{step.description}</p></div>
            </li>
          ))}
        </ol>
      </section>

      <section className="landing-detail-bottom-cta">
        <span className="landing-eyebrow">YOUR SPACE IS READY WHEN YOU ARE</span>
        <h2>{detail.closing}</h2>
        <button className="button button-primary landing-main-cta" type="button" onClick={onCreateAccount}>Create your Shanlog account <ArrowUpRight size={16} /></button>
      </section>
    </div>
  )
}

// Collect a new or existing record, including rich text and type-specific fields.
function CreateRecordModal({
  initialType,
  initialRecord,
  initialCaseId,
  onClose,
  onSave,
}: {
  initialType: RecordKind
  initialRecord?: WorkspaceRecord
  initialCaseId?: string
  onClose: () => void
  onSave: (draft: RecordDraft, existingRecord?: WorkspaceRecord) => Promise<void>
}) {
  const type = initialRecord?.type ?? initialType
  const [title, setTitle] = useState(initialRecord?.title ?? '')
  const [body, setBody] = useState(initialRecord?.body ?? '')
  const [bodyHtml, setBodyHtml] = useState(initialRecord?.bodyHtml ?? '')
  const caseId = initialRecord?.caseId ?? initialCaseId ?? ''
  const [sourceUrl, setSourceUrl] = useState(initialRecord?.sourceUrl ?? '')
  const [publication, setPublication] = useState(initialRecord?.publication ?? '')
  const [publishedAt, setPublishedAt] = useState(initialRecord?.publishedAt ?? '')
  const [keyTakeaway, setKeyTakeaway] = useState(initialRecord?.keyTakeaway ?? '')
  const [tagInput, setTagInput] = useState(initialRecord?.tags?.join(', ') ?? '')
  const [stickyNotes, setStickyNotes] = useState(initialRecord?.stickyNotes ?? [])
  const [stickyDraft, setStickyDraft] = useState('')
  const [stickers, setStickers] = useState(initialRecord?.stickers ?? [])
  const [file, setFile] = useState<File | null>(null)
  const [attachmentLink, setAttachmentLink] = useState(initialRecord?.attachment?.external ? initialRecord.attachment.url : '')
  const [removeAttachment, setRemoveAttachment] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editorOpenedAt] = useState(() => new Date())
  const activeStickyDrag = useRef<{
    id: string
    offsetX: number
    offsetY: number
    target: HTMLButtonElement
    pointerId: number
  } | null>(null)
  const activeStickyResize = useRef<{
    id: string
    startX: number
    startY: number
    width: number
    height: number
    target: HTMLButtonElement
    pointerId: number
  } | null>(null)
  const isCaseItem = type === 'note'
  const handleRichTextChange = useCallback((text: string, html: string) => {
    setBody(text)
    setBodyHtml(html)
  }, [])

  function renderAttachmentUpload() {
    if (!isSupabaseConfigured) {
      return <div className="storage-unavailable"><LockKeyhole size={15} /><span>Set up Supabase Storage for direct uploads, or add a Drive or Dropbox link instead.</span></div>
    }

    return (
      <label className={`upload-field${type === 'article' ? ' article-upload-field' : ''}`}>
        <span className="upload-icon"><Upload size={17} /></span>
        <span><strong>{file ? file.name : type === 'article' ? 'Add an article image or clipping' : 'Attach an image or PDF'}</strong><small>JPG, PNG, WebP or PDF · 15 MB max</small></span>
        <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(event) => { const selectedFile = event.target.files?.[0] ?? null; setFile(selectedFile); if (selectedFile) setAttachmentLink('') }} />
        {file && <button className="icon-button upload-clear" type="button" aria-label="Remove attachment" onClick={(event) => { event.preventDefault(); setFile(null); if (fileInputRef.current) fileInputRef.current.value = '' }}><X size={15} /></button>}
      </label>
    )
  }

  function renderExistingAttachment() {
    if (!initialRecord?.attachment || removeAttachment) return null
    return (
      <div className="existing-attachment">
        <span>Current attachment: <strong>{initialRecord.attachment.name}</strong></span>
        <button className="text-button" type="button" onClick={() => { setRemoveAttachment(true); setAttachmentLink('') }}>Remove</button>
      </div>
    )
  }

  function addStickyNote() {
    const text = stickyDraft.trim()
    if (!text) return
    setStickyNotes((current) => [...current, {
      id: crypto.randomUUID(),
      text,
      color: stickyNoteColors[current.length % stickyNoteColors.length],
      position: {
        x: 280,
        y: 110 + (current.length % 4) * 108,
      },
      size: {
        width: 170,
        height: 88,
      },
    }])
    setStickyDraft('')
  }

  function startStickyDrag(noteId: string, event: React.PointerEvent<HTMLButtonElement>) {
    const paper = event.currentTarget.closest('.book-paper') as HTMLElement | null
    const card = event.currentTarget.closest('.sticky-note-card') as HTMLElement | null
    if (!paper || !card) return

    const paperRect = paper.getBoundingClientRect()
    const cardRect = card.getBoundingClientRect()
    activeStickyDrag.current = {
      id: noteId,
      offsetX: event.clientX - cardRect.left,
      offsetY: event.clientY - cardRect.top,
      target: event.currentTarget,
      pointerId: event.pointerId,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()

    const noteIndex = stickyNotes.findIndex((note) => note.id === noteId)
    const paperPosition = cardRect.left >= paperRect.left
      ? cardRect.left - paperRect.left
      : 280
    if (!stickyNotes[noteIndex]?.position) {
      setStickyNotes((current) => current.map((note, index) => index === noteIndex
        ? { ...note, position: { x: paperPosition, y: 110 + (noteIndex % 4) * 108 } }
        : note))
    }
  }

  function moveStickyNote(noteId: string, event: React.PointerEvent<HTMLDivElement>) {
    if (!activeStickyDrag.current || activeStickyDrag.current.id !== noteId) return
    const paper = event.currentTarget.closest('.book-paper') as HTMLElement | null
    if (!paper) return

    const paperRect = paper.getBoundingClientRect()
    const cardWidth = event.currentTarget.offsetWidth
    const cardHeight = event.currentTarget.offsetHeight
    const x = Math.min(
      Math.max(event.clientX - paperRect.left - activeStickyDrag.current.offsetX, 12),
      Math.max(12, paperRect.width - cardWidth - 12),
    )
    const y = Math.min(
      Math.max(event.clientY - paperRect.top - activeStickyDrag.current.offsetY, 12),
      Math.max(12, paperRect.height - cardHeight - 12),
    )

    setStickyNotes((current) => current.map((note) => note.id === noteId
      ? { ...note, position: { x, y } }
      : note))
  }

  function stopStickyDrag() {
    const drag = activeStickyDrag.current
    if (drag?.target.hasPointerCapture(drag.pointerId)) {
      drag.target.releasePointerCapture(drag.pointerId)
    }
    activeStickyDrag.current = null
  }

  function startStickyResize(noteId: string, event: React.PointerEvent<HTMLButtonElement>) {
    const card = event.currentTarget.closest('.sticky-note-card') as HTMLElement | null
    if (!card) return
    activeStickyResize.current = {
      id: noteId,
      startX: event.clientX,
      startY: event.clientY,
      width: card.offsetWidth,
      height: card.offsetHeight,
      target: event.currentTarget,
      pointerId: event.pointerId,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  function resizeStickyNote(noteId: string, event: React.PointerEvent<HTMLDivElement>) {
    const resize = activeStickyResize.current
    if (!resize || resize.id !== noteId) return
    const paper = event.currentTarget.closest('.book-paper') as HTMLElement | null
    if (!paper) return

    const cardRect = event.currentTarget.getBoundingClientRect()
    const paperRect = paper.getBoundingClientRect()
    const width = Math.min(
      Math.max(resize.width + event.clientX - resize.startX, 120),
      Math.max(120, paperRect.right - cardRect.left - 12),
    )
    const height = Math.min(
      Math.max(resize.height + event.clientY - resize.startY, 72),
      Math.max(72, paperRect.bottom - cardRect.top - 12),
    )

    setStickyNotes((current) => current.map((note) => note.id === noteId
      ? { ...note, size: { width, height } }
      : note))
  }

  function stopStickyResize() {
    const resize = activeStickyResize.current
    if (resize?.target.hasPointerCapture(resize.pointerId)) {
      resize.target.releasePointerCapture(resize.pointerId)
    }
    activeStickyResize.current = null
  }

  function toggleSticker(sticker: string) {
    setStickers((current) => current.includes(sticker)
      ? current.filter((item) => item !== sticker)
      : [...current, sticker])
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (isCaseItem && !caseId) {
      setError('Open a research project to add a case note.')
      return
    }
    if (file && file.size > 15 * 1024 * 1024) {
      setError('Attachments must be 15 MB or smaller.')
      return
    }
    if (file && !['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Choose a JPG, PNG, WebP image, or PDF attachment.')
      return
    }
    let safeAttachmentLink = ''
    if (attachmentLink.trim()) {
      try {
        const parsedLink = new URL(attachmentLink.trim())
        if (!['http:', 'https:'].includes(parsedLink.protocol)) throw new Error('Unsupported link protocol')
        safeAttachmentLink = parsedLink.href
      } catch {
        setError('Enter a valid Google Drive or Dropbox share link.')
        return
      }
    }

    setBusy(true)
    try {
      await onSave({
        type,
        title: title.trim(),
        body: body.trim(),
        bodyHtml,
        caseId,
        sourceUrl: sourceUrl.trim(),
        publication: publication.trim(),
        publishedAt,
        keyTakeaway: keyTakeaway.trim(),
        stickyNotes,
        stickers,
        file,
        attachmentLink: safeAttachmentLink,
        existingAttachment: initialRecord?.attachment && !removeAttachment ? initialRecord.attachment : null,
        removeAttachment,
        tags: parseTags(tagInput),
      }, initialRecord)
      onClose()
    } catch (caught) {
      setError(messageFrom(caught))
    } finally {
      setBusy(false)
    }
  }

  function updateStickyNote(id: string, text: string) {
    setStickyNotes((current) => current.map((note) => note.id === id ? { ...note, text } : note))
  }

  function removeStickyNote(id: string) {
    setStickyNotes((current) => current.filter((note) => note.id !== id))
  }

  const editorLayoutClass = type === 'journal'
    ? 'journal-editor-layout'
    : type === 'case'
      ? 'research-editor-layout'
      : type === 'article'
        ? 'article-editor-layout'
        : 'note-editor-layout'

  return (
    <div className="record-editor-screen">
      <form className="record-editor-form" onSubmit={submit}>
        <header className="record-editor-header">
          <button className="editor-back-button" type="button" onClick={onClose}><ArrowLeft size={16} /> Back to workspace</button>
          <div className="editor-route-title"><span>{kindLabels[type].toUpperCase()}</span><strong>{initialRecord ? 'Continue your draft' : 'A new page'}</strong></div>
          <button className="button button-primary editor-save-button" disabled={busy}>{busy ? 'Saving…' : 'Save page'} <ArrowUpRight size={16} /></button>
        </header>
        <section className={`book-editor-page ${editorLayoutClass}`} aria-label={`${kindLabels[type]} editor`}>
          <div className="book-editor-layout">
            <div className="book-editor-main">
              <article className="book-paper">
                <div className="book-paper-topline"><span>{type === 'journal' ? 'JOURNAL NOTEBOOK' : type === 'article' ? 'CLIPPINGS & SOURCES' : type === 'case' ? 'RESEARCH NOTEBOOK' : type === 'note' ? 'CASE NOTEBOOK' : 'PERSONAL NOTEBOOK'}</span><span>{formatDate(initialRecord?.createdAt?.toDate() ?? editorOpenedAt, { month: 'short', day: 'numeric', year: 'numeric' })}</span></div>
                {stickers.length > 0 && <div className="book-paper-stickers" aria-label="Selected stickers">{stickers.map((sticker) => <span key={sticker}>{sticker}</span>)}</div>}
                <label className="book-title-label">{type === 'case' ? 'Research title' : type === 'article' ? 'Article headline' : type === 'note' ? 'Note title' : 'Journal title'}
                  <input className="book-title-input" autoFocus value={title} onChange={(event) => setTitle(event.target.value)} placeholder={type === 'case' ? 'Name this line of inquiry…' : type === 'article' ? 'Give this article a headline…' : 'Give this page a title…'} required />
                </label>
                {type === 'article' && (
                  <>
                    <div className="article-source-grid book-article-fields">
                      <label className="field-label">Newspaper / publication
                        <input value={publication} onChange={(event) => setPublication(event.target.value)} placeholder="e.g. The Daily Chronicle" maxLength={100} />
                      </label>
                      <label className="field-label">Publication date
                        <input type="date" value={publishedAt} onChange={(event) => setPublishedAt(event.target.value)} />
                      </label>
                      <label className="field-label article-url-field">Article URL
                        <input type="url" value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} placeholder="https://newspaper.com/story" />
                      </label>
                    </div>
                    <label className="field-label article-takeaway-field">Main point / key takeaway
                      <textarea value={keyTakeaway} onChange={(event) => setKeyTakeaway(event.target.value)} placeholder="What is the most important thing this article says?" rows={3} spellCheck />
                    </label>
                  </>
                )}
                <div className="book-writing-label">{type === 'journal' ? 'TODAY’S THOUGHTS' : type === 'case' ? 'BACKGROUND & DETAILS' : type === 'article' ? 'YOUR NOTES & QUOTES' : 'CASE NOTES'}</div>
                <div className="book-paper-writing">
                  <Suspense fallback={<div className="rich-editor-loading" aria-label="Loading writing tools" />}>
                    <RichTextEditor initialContent={initialRecord?.bodyHtml || initialRecord?.body || '<p></p>'} ariaLabel={type === 'article' ? 'Article notes editor' : 'Entry editor'} onChange={handleRichTextChange} />
                  </Suspense>
                </div>
                {stickyNotes.length > 0 && (
                  <div className="sticky-note-list book-paper-sticky-notes" aria-label="Sticky notes attached to this page">
                    {stickyNotes.map((note, index) => {
                      const fallbackPosition = { x: 280, y: 110 + (index % 4) * 108 }
                      const position = note.position ?? fallbackPosition
                      const size = note.size ?? { width: 170, height: 88 }
                      return (
                        <div
                          className="sticky-note-card"
                          key={note.id}
                          style={{
                            backgroundColor: note.color,
                            left: `${position.x}px`,
                            top: `${position.y}px`,
                            width: `${size.width}px`,
                            height: `${size.height}px`,
                          }}
                          onPointerMove={(event) => {
                            moveStickyNote(note.id, event)
                            resizeStickyNote(note.id, event)
                          }}
                          onPointerUp={() => {
                            stopStickyDrag()
                            stopStickyResize()
                          }}
                          onPointerCancel={() => {
                            stopStickyDrag()
                            stopStickyResize()
                          }}
                        >
                          <button
                            className="sticky-note-drag-handle"
                            type="button"
                            aria-label="Drag sticky note"
                            title="Drag to move this sticky note"
                            onPointerDown={(event) => startStickyDrag(note.id, event)}
                          >
                            <StickyNote size={12} /> <span>Move</span>
                          </button>
                          <textarea aria-label="Sticky note text" value={note.text} onChange={(event) => updateStickyNote(note.id, event.target.value)} rows={3} spellCheck />
                          <button className="icon-button" type="button" aria-label="Remove sticky note" onClick={(event) => { event.preventDefault(); removeStickyNote(note.id) }}><X size={13} /></button>
                          <button
                            className="sticky-note-resize-handle"
                            type="button"
                            aria-label="Resize sticky note"
                            title="Drag to resize this sticky note"
                            onPointerDown={(event) => startStickyResize(note.id, event)}
                          ><span /></button>
                        </div>
                      )
                    })}
                  </div>
                )}
                <div className="spellcheck-note">Spelling suggestions are provided by your browser.</div>
                {error && <div className="form-error" role="alert">{error}</div>}
              </article>
            </div>
            <aside className="book-editor-sidebar">
              <section className="editor-side-card">
                <div className="editor-side-heading"><span className="editor-side-icon"><Upload size={15} /></span><div><strong>{type === 'article' ? 'Image or clipping' : 'Attachments'}</strong><small>Optional · 15 MB max</small></div></div>
                {renderAttachmentUpload()}
                {renderExistingAttachment()}
                <label className="field-label share-link-label">Shared file link <span className="optional-label">OPTIONAL</span>
                  <input type="url" value={attachmentLink} onChange={(event) => { const value = event.target.value; setAttachmentLink(value); if (value) { setFile(null); if (fileInputRef.current) fileInputRef.current.value = '' } }} placeholder="https://drive.google.com/…" />
                </label>
              </section>
              <section className="editor-side-card sticky-note-composer-card">
                <div className="editor-side-heading"><span className="editor-side-icon sticky-icon"><StickyNote size={15} /></span><div><strong>Sticky notes</strong><small>Add a reminder to this page</small></div></div>
                <textarea className="sticky-note-compose" value={stickyDraft} onChange={(event) => setStickyDraft(event.target.value)} placeholder="Write a sticky note…" rows={2} spellCheck />
                <button className="button button-quiet add-sticky-button" type="button" onClick={addStickyNote} disabled={!stickyDraft.trim()}><Plus size={14} /> Add sticky note</button>
              </section>
              <section className="editor-side-card">
                <div className="editor-side-heading"><span className="editor-side-icon sticker-icon">✨</span><div><strong>Stickers</strong><small>Add a little personality</small></div></div>
                <div className="sticker-picker">
                  {stickerOptions.map((sticker) => <button className={stickers.includes(sticker) ? 'sticker-option sticker-selected' : 'sticker-option'} key={sticker} type="button" aria-label={`Toggle sticker ${sticker}`} aria-pressed={stickers.includes(sticker)} onClick={() => toggleSticker(sticker)}>{sticker}</button>)}
                </div>
              </section>
              <section className="editor-side-card">
                <div className="editor-side-heading"><span className="editor-side-icon tag-icon"><Tag size={15} /></span><div><strong>Tags</strong><small>Make this page easy to find</small></div></div>
                <label className="field-label editor-tags-field"><span className="sr-only">Tags</span>
                  <input value={tagInput} onChange={(event) => setTagInput(event.target.value)} placeholder="Separate tags with commas" maxLength={300} />
                </label>
              </section>
            </aside>
          </div>
        </section>
      </form>
    </div>
  )
}

// Account preferences: nickname, Firebase reset link, appearance, and exports.
function SettingsPage({
  nickname: savedNickname,
  theme,
  user,
  onSaveNickname,
  onToggleTheme,
  onSendPasswordReset,
  onExport,
}: {
  nickname: string
  theme: Theme
  user: User
  onSaveNickname: (nickname: string) => Promise<void>
  onToggleTheme: () => void
  onSendPasswordReset: () => Promise<void>
  onExport: (format: 'json' | 'markdown' | 'pdf') => Promise<void>
}) {
  const [nickname, setNickname] = useState(savedNickname)
  const [nicknameBusy, setNicknameBusy] = useState(false)
  const [nicknameError, setNicknameError] = useState('')
  const [nicknameSaved, setNicknameSaved] = useState('')
  const [resetBusy, setResetBusy] = useState(false)
  const [resetError, setResetError] = useState('')
  const [resetSent, setResetSent] = useState(false)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportError, setExportError] = useState('')
  const [exportNotice, setExportNotice] = useState('')

  async function saveNickname(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setNicknameError('')
    setNicknameSaved('')
    if (!nickname.trim()) {
      setNicknameError('Enter a nickname before saving.')
      return
    }

    setNicknameBusy(true)
    try {
      await onSaveNickname(nickname.trim())
      setNickname(nickname.trim())
      setNicknameSaved('Nickname saved.')
    } catch (caught) {
      setNicknameError(messageFrom(caught))
    } finally {
      setNicknameBusy(false)
    }
  }

  async function sendResetLink() {
    setResetError('')
    setResetSent(false)
    setResetBusy(true)
    try {
      await onSendPasswordReset()
      setResetSent(true)
    } catch (caught) {
      setResetError(messageFrom(caught))
    } finally {
      setResetBusy(false)
    }
  }

  async function exportData(format: 'json' | 'markdown' | 'pdf') {
    setExportBusy(true)
    setExportError('')
    setExportNotice('')
    try {
      await onExport(format)
      setExportNotice('Your export is ready.')
    } catch (caught) {
      setExportError(messageFrom(caught))
    } finally {
      setExportBusy(false)
    }
  }

  return (
    <div className="settings-page">
      <section className="panel settings-panel">
        <div className="settings-section-heading">
          <div><span className="eyebrow">YOUR ACCOUNT</span><h2>Profile</h2></div>
          <span className="settings-avatar">{initials(user, nickname || savedNickname)}</span>
        </div>
        <form className="settings-form" onSubmit={(event) => void saveNickname(event)}>
          <label className="field-label">Nickname
            <input autoComplete="nickname" value={nickname} onChange={(event) => setNickname(event.target.value)} placeholder="How should Shanlog address you?" maxLength={60} required />
            <small className="field-help">This name appears in your workspace and on your profile.</small>
          </label>
          <label className="field-label">Email address
            <input value={user.email ?? ''} readOnly aria-readonly="true" />
          </label>
          {nicknameError && <div className="form-error" role="alert">{nicknameError}</div>}
          {nicknameSaved && <p className="settings-success" role="status">{nicknameSaved}</p>}
          <button className="button button-primary" disabled={nicknameBusy}>{nicknameBusy ? 'Saving…' : 'Save nickname'}</button>
        </form>
      </section>

      <section className="panel settings-panel">
        <div className="settings-section-heading">
          <div><span className="eyebrow">SECURITY</span><h2>Password reset</h2></div>
          <LockKeyhole size={19} />
        </div>
        <p className="settings-description">We’ll email a secure link to <strong>{user.email || 'your account email'}</strong>. Open it to choose a new password—your current password isn’t needed.</p>
        {resetError && <div className="form-error" role="alert">{resetError}</div>}
        {resetSent && <p className="settings-success" role="status">Password reset link sent. Check your inbox and spam folder.</p>}
        <button className="button button-primary settings-reset-button" type="button" onClick={() => void sendResetLink()} disabled={resetBusy || !user.email}>
          {resetBusy ? 'Sending link…' : 'Send password reset link'}
        </button>
        {!user.email && <small className="field-help">Password reset is unavailable because this account has no email address.</small>}
      </section>

      <section className="panel settings-panel settings-appearance">
        <div><span className="eyebrow">PREFERENCES</span><h2>Appearance</h2><p>Choose the look that feels right for your desk.</p></div>
        <div className="appearance-control"><span>{theme === 'dark' ? 'Dark mode' : 'Light mode'}</span><ThemeToggle theme={theme} onToggle={onToggleTheme} /></div>
      </section>

      <section className="panel settings-panel settings-export">
        <div className="settings-section-heading">
          <div><span className="eyebrow">YOUR DATA</span><h2>Export workspace</h2></div>
          <ArrowDownLeft size={19} />
        </div>
        <p className="settings-description">Download your records as JSON, Markdown, or PDF. Exports include items in Trash; attached files are listed by name, not embedded.</p>
        {exportError && <div className="form-error" role="alert">{exportError}</div>}
        {exportNotice && <p className="settings-success" role="status">{exportNotice}</p>}
        <div className="export-actions">
          <button className="button button-quiet" type="button" disabled={exportBusy} onClick={() => void exportData('json')}>{exportBusy ? 'Preparing…' : 'JSON backup'}</button>
          <button className="button button-quiet" type="button" disabled={exportBusy} onClick={() => void exportData('markdown')}>{exportBusy ? 'Preparing…' : 'Markdown'}</button>
          <button className="button button-primary" type="button" disabled={exportBusy} onClick={() => void exportData('pdf')}>{exportBusy ? 'Preparing…' : 'Export PDF'}</button>
        </div>
      </section>
    </div>
  )
}

// Root app: auth/session state, Firestore records, workspace actions, and routing.
function App() {
  const [theme, setTheme] = useState<Theme>(() => {
    const savedTheme = localStorage.getItem('shanlog-theme') ?? localStorage.getItem('fieldnotes-theme')
    return savedTheme === 'light' ? 'light' : 'dark'
  })
  const [user, setUser] = useState<User | null>(null)
  const [profileOverride, setProfileOverride] = useState<{ uid: string; name: string } | null>(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [records, setRecords] = useState<WorkspaceRecord[]>([])
  const [recordsOwnerUid, setRecordsOwnerUid] = useState<string | null>(null)
  const [recordsLoading, setRecordsLoading] = useState(false)
  const [today] = useState(() => new Date())
  const [page, setPage] = useState<Page>('overview')
  const [selectedCase, setSelectedCase] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [createType, setCreateType] = useState<RecordKind>('journal')
  const [createCaseId, setCreateCaseId] = useState('')
  const [editingRecord, setEditingRecord] = useState<WorkspaceRecord | null>(null)
  const [readingRecordId, setReadingRecordId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [selectedTag, setSelectedTag] = useState('')
  const [error, setError] = useState('')
  const [operationWarning, setOperationWarning] = useState('')
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const purgingExpiredRecords = useRef(false)

  useEffect(() => {
    if (!mobileNavOpen) return

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setMobileNavOpen(false)
    }

    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [mobileNavOpen])
  const displayName = user && profileOverride?.uid === user.uid
    ? profileOverride.name
    : user?.displayName || user?.email || 'Me'

  // Apply the chosen theme and remember it for the next visit.
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('shanlog-theme', theme)
  }, [theme])

  function toggleTheme() {
    const nextTheme = theme === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset.theme = nextTheme
    localStorage.setItem('shanlog-theme', nextTheme)
    setTheme(nextTheme)
  }

  // Subscribe to Firebase Authentication and clean up its listener on unmount.
  useEffect(() => {
    if (!auth) {
      setAuthLoading(false)
      return
    }
    return onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser)
      setAuthLoading(false)
      if (nextUser) {
        const publicHash = window.location.hash.slice(1)
        if (['journal', 'research', 'articles', 'top', 'workspaces', 'features', 'contact', 'terms'].includes(publicHash)) {
          window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
        }
      }
    })
  }, [])

  // Load only this user's records and keep the workspace current via snapshots.
  useEffect(() => {
    if (!user || !db) {
      setRecords([])
      setRecordsOwnerUid(null)
      return
    }
    setRecordsLoading(true)
    return onSnapshot(
      query(collection(db, 'users', user.uid, 'records'), orderBy('updatedAt', 'desc')),
      (snapshot) => {
        setRecords(snapshot.docs.map((item) => ({ id: item.id, ...item.data() }) as WorkspaceRecord))
        setRecordsOwnerUid(user.uid)
        setRecordsLoading(false)
        setError('')
      },
      (caught) => {
        setError(`Could not load your workspace: ${messageFrom(caught)}`)
        setRecordsLoading(false)
      },
    )
  }, [user])

  // Derive workspace lists and filters from the current user's record snapshot.
  const userRecords = recordsOwnerUid === user?.uid ? records : EMPTY_RECORDS
  const activeRecords = useMemo(() => userRecords.filter((record) => !record.deletedAt), [userRecords])
  const readingRecord = activeRecords.find((record) => record.id === readingRecordId) ?? null
  const trashedRecords = useMemo(() => userRecords.filter((record) => Boolean(record.deletedAt)), [userRecords])
  const cases = useMemo(() => activeRecords.filter((record) => record.type === 'case'), [activeRecords])
  const journal = useMemo(() => activeRecords.filter((record) => record.type === 'journal'), [activeRecords])
  const articles = useMemo(() => activeRecords.filter((record) => record.type === 'article'), [activeRecords])
  const availableTags = useMemo(() => [...new Set(activeRecords.flatMap((record) => record.tags ?? []))].sort((a, b) => a.localeCompare(b)), [activeRecords])
  const activeCase = cases.find((record) => record.id === selectedCase)
  const filteredRecords = useMemo(() => activeRecords.filter((record) => {
    const matchesSearch = `${record.title} ${record.body} ${record.publication ?? ''} ${record.keyTakeaway ?? ''} ${(record.tags ?? []).join(' ')}`.toLowerCase().includes(search.toLowerCase())
    const matchesTag = !selectedTag || record.tags?.includes(selectedTag)
    if (page === 'journal') return record.type === 'journal' && matchesSearch && matchesTag
    if (page === 'cases') return record.type === 'case' && matchesSearch && matchesTag
    if (page === 'articles') return record.type === 'article' && matchesSearch && matchesTag
    if (page === 'pinned') return Boolean(record.pinned) && matchesSearch && matchesTag
    return matchesSearch && matchesTag
  }), [activeRecords, page, search, selectedTag])

  function navigateToPage(nextPage: Page) {
    setPage(nextPage)
    setSelectedCase(null)
    setReadingRecordId(null)
    setMobileNavOpen(false)
  }

  function openRecord(record: WorkspaceRecord) {
    setReadingRecordId(record.id)
    setMobileNavOpen(false)
  }

  // Open the shared editor in create or edit mode with the correct record type.
  function openCreate(type: RecordKind, caseId = '') {
    setReadingRecordId(null)
    setCreateType(type)
    setCreateCaseId(caseId)
    setEditingRecord(null)
    setCreating(true)
    setError('')
    setOperationWarning('')
  }

  function openEdit(record: WorkspaceRecord) {
    setReadingRecordId(null)
    setEditingRecord(record)
    setCreateType(record.type)
    setCreateCaseId(record.caseId ?? '')
    setCreating(true)
    setError('')
    setOperationWarning('')
  }

  // Upload any new attachment, then create or update its Firestore metadata.
  async function saveRecord(draft: RecordDraft, existingRecord?: WorkspaceRecord) {
    setOperationWarning('')
    if (!user || !db) throw new Error('Your Firebase connection is not ready. Check your project configuration.')
    let attachment: WorkspaceAttachment | null = null
    if (draft.file) {
      if (!supabase) throw new Error('Supabase Storage is not configured. Add its project URL and publishable key.')
      const safeName = draft.file.name.replace(/[^\w.-]/g, '_')
      const path = `${user.uid}/${crypto.randomUUID()}-${safeName}`
      const { data, error } = await supabase.storage
        .from(supabaseAttachmentBucket)
        .upload(path, draft.file, { contentType: draft.file.type, upsert: false })
      if (error) throw error
      attachment = {
        name: draft.file.name,
        url: '',
        contentType: draft.file.type,
        provider: 'supabase',
        path: data.path,
      }
    } else if (draft.attachmentLink) {
      attachment = {
        name: 'Shared file link',
        url: draft.attachmentLink,
        contentType: 'text/uri-list',
        external: true,
      }
    } else if (!draft.removeAttachment) {
      attachment = draft.existingAttachment
    }
    const recordData = {
      type: draft.type,
      title: draft.title,
      body: draft.body,
      bodyHtml: draft.bodyHtml,
      caseId: draft.type === 'note' ? draft.caseId || null : null,
      sourceUrl: draft.type === 'article' ? draft.sourceUrl || null : null,
      publication: draft.type === 'article' ? draft.publication || null : null,
      publishedAt: draft.type === 'article' ? draft.publishedAt || null : null,
      keyTakeaway: draft.type === 'article' ? draft.keyTakeaway || null : null,
      stickyNotes: draft.stickyNotes,
      stickers: draft.stickers,
      attachment,
      tags: draft.tags,
      updatedAt: serverTimestamp(),
    }
    if (existingRecord) {
      await updateDoc(doc(db, 'users', user.uid, 'records', existingRecord.id), recordData)
      const oldAttachment = existingRecord.attachment
      if (oldAttachment?.provider === 'supabase' && oldAttachment.path && oldAttachment.path !== attachment?.path && supabase) {
        const { error: removeError } = await supabase.storage.from(supabaseAttachmentBucket).remove([oldAttachment.path])
        if (removeError) setOperationWarning(`Saved your changes, but could not remove the old attachment: ${messageFrom(removeError)}`)
      }
    } else {
      await addDoc(collection(db, 'users', user.uid, 'records'), { ...recordData, createdAt: serverTimestamp() })
    }
  }

  // Remove only files owned by the private Supabase attachment bucket.
  const removeStoredAttachment = useCallback(async (attachment: WorkspaceAttachment | null) => {
    if (attachment?.provider !== 'supabase' || !attachment.path) return
    if (!supabase) throw new Error('Supabase Storage is not configured, so the attached file could not be removed.')
    const { error: removeError } = await supabase.storage.from(supabaseAttachmentBucket).remove([attachment.path])
    if (removeError) throw removeError
  }, [])

  // Soft-delete a record so it can be restored during the retention window.
  async function moveToTrash(record: WorkspaceRecord) {
    setOperationWarning('')
    if (!user || !db) throw new Error('Your Firebase connection is not ready. Check your project configuration.')
    await updateDoc(doc(db, 'users', user.uid, 'records', record.id), {
      deletedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
    if (selectedCase === record.id) {
      setSelectedCase(null)
      setPage('cases')
    }
  }

  // Confirm a user's request before moving a record into Trash.
  function requestDelete(record: WorkspaceRecord) {
    const message = `Move "${record.title}" to Trash? You can restore it for 90 days.`
    if (!window.confirm(message)) return
    void moveToTrash(record).catch((caught: unknown) => setError(`Could not move record to Trash: ${messageFrom(caught)}`))
  }

  // Permanently remove a record and its stored file, preserving linked notes.
  const permanentlyDeleteRecord = useCallback(async (record: WorkspaceRecord) => {
    if (!user || !db) throw new Error('Your Firebase connection is not ready. Check your project configuration.')
    const recordRef = doc(db, 'users', user.uid, 'records', record.id)
    if (record.type === 'case') {
      const linkedRecords = userRecords.filter((item) => item.caseId === record.id)
      if (!linkedRecords.length) {
        await deleteDoc(recordRef)
      } else {
        for (let offset = 0; offset < linkedRecords.length; offset += 499) {
          const batch = writeBatch(db)
          const chunk = linkedRecords.slice(offset, offset + 499)
          for (const linkedRecord of chunk) {
            batch.update(doc(db, 'users', user.uid, 'records', linkedRecord.id), {
              caseId: null,
              updatedAt: serverTimestamp(),
            })
          }
          if (offset + chunk.length === linkedRecords.length) batch.delete(recordRef)
          await batch.commit()
        }
      }
    } else {
      await deleteDoc(recordRef)
    }

    try {
      await removeStoredAttachment(record.attachment)
    } catch (caught) {
      setOperationWarning(`Removed the record, but could not remove its stored attachment: ${messageFrom(caught)}`)
    }
  }, [removeStoredAttachment, user, userRecords])

  // Restore a soft-deleted record and make it active in its workspace again.
  async function restoreRecord(record: WorkspaceRecord) {
    if (!user || !db) throw new Error('Your Firebase connection is not ready. Check your project configuration.')
    await updateDoc(doc(db, 'users', user.uid, 'records', record.id), {
      deletedAt: null,
      updatedAt: serverTimestamp(),
    })
  }

  // Toggle the pin flag used by the Pinned workspace.
  async function togglePinned(record: WorkspaceRecord) {
    if (!user || !db) throw new Error('Your Firebase connection is not ready. Check your project configuration.')
    await updateDoc(doc(db, 'users', user.uid, 'records', record.id), {
      pinned: !record.pinned,
      updatedAt: serverTimestamp(),
    })
  }

  function requestTogglePin(record: WorkspaceRecord) {
    void togglePinned(record).catch((caught: unknown) => setError(`Could not update pin: ${messageFrom(caught)}`))
  }

  // Purge records past the 90-day Trash window while this signed-in app is open.
  useEffect(() => {
    if (!user || !db || recordsOwnerUid !== user.uid) return
    async function purgeExpiredTrash() {
      if (purgingExpiredRecords.current) return
      const cutoff = Date.now() - 90 * 24 * 60 * 60 * 1000
      const expiredRecords = userRecords.filter((record) => record.deletedAt && record.deletedAt.toDate().getTime() <= cutoff)
      if (!expiredRecords.length) return

      purgingExpiredRecords.current = true
      try {
        for (const record of expiredRecords) await permanentlyDeleteRecord(record)
      } catch (caught) {
        setOperationWarning(`Could not finish automatic Trash cleanup: ${messageFrom(caught)}`)
      } finally {
        purgingExpiredRecords.current = false
      }
    }

    void purgeExpiredTrash()
    const timer = window.setInterval(() => void purgeExpiredTrash(), 60 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [permanentlyDeleteRecord, recordsOwnerUid, user, userRecords])

  // Serialize all workspace records to a user-downloaded JSON, Markdown, or PDF.
  async function exportWorkspace(format: 'json' | 'markdown' | 'pdf') {
    const projectNames = new Map(userRecords.filter((record) => record.type === 'case').map((record) => [record.id, record.title]))
    const exportedRecords = userRecords.map((record) => ({
      ...record,
      createdAt: record.createdAt?.toDate().toISOString() ?? null,
      updatedAt: record.updatedAt?.toDate().toISOString() ?? null,
      deletedAt: record.deletedAt?.toDate().toISOString() ?? null,
    }))
    const filename = `shanlog-export-${dateKey(new Date())}`

    if (format === 'json') {
      downloadFile(JSON.stringify({ app: 'Shanlog', exportedAt: new Date().toISOString(), records: exportedRecords }, null, 2), 'application/json', `${filename}.json`)
      return
    }

    if (format === 'markdown') {
      const markdown = exportedRecords.map((record) => [
        `# ${record.title}`,
        '',
        `- Type: ${kindLabels[record.type]}`,
        `- Created: ${record.createdAt ? formatDate(new Date(record.createdAt)) : 'Unknown'}`,
        `- Tags: ${(record.tags ?? []).join(', ') || 'None'}`,
        record.publication ? `- Publication: ${record.publication}` : '',
        record.publishedAt ? `- Publication date: ${record.publishedAt}` : '',
        record.keyTakeaway ? `- Main point: ${record.keyTakeaway}` : '',
        record.stickers?.length ? `- Stickers: ${record.stickers.join(' ')}` : '',
        record.caseId ? `- Research project: ${projectNames.get(record.caseId) ?? 'Unavailable'}` : '',
        record.pinned ? '- Pinned: Yes' : '',
        record.deletedAt ? '- Status: In Trash' : '',
        record.body,
        record.stickyNotes?.length ? `Sticky notes:\n${record.stickyNotes.map((note) => `- ${note.text}`).join('\n')}` : '',
        record.sourceUrl ? `Source: ${record.sourceUrl}` : '',
        record.attachment ? `Attachment: ${record.attachment.name}` : '',
      ].filter(Boolean).join('\n')).join('\n\n---\n\n')
      downloadFile(`# Shanlog export\n\nExported ${formatDate(new Date())}\n\n${markdown}`, 'text/markdown;charset=utf-8', `${filename}.md`)
      return
    }

    const { jsPDF } = await import('jspdf')
    const pdf = new jsPDF()
    const margin = 14
    const pageHeight = pdf.internal.pageSize.getHeight()
    let y = margin
    pdf.setFont('helvetica', 'bold')
    pdf.setFontSize(18)
    pdf.text('Shanlog export', margin, y)
    y += 9
    pdf.setFont('helvetica', 'normal')
    pdf.setFontSize(9)
    pdf.text(`Exported ${formatDate(new Date())} · ${exportedRecords.length} records`, margin, y)
    y += 9

    function writePdfText(text: string, fontSize: number, bold = false) {
      pdf.setFont('helvetica', bold ? 'bold' : 'normal')
      pdf.setFontSize(fontSize)
      const lines = pdf.splitTextToSize(text || ' ', pdf.internal.pageSize.getWidth() - margin * 2)
      for (const line of lines) {
        if (y > pageHeight - margin) {
          pdf.addPage()
          y = margin
        }
        pdf.text(line, margin, y)
        y += fontSize * 0.45
      }
    }

    for (const record of exportedRecords) {
      if (y > pageHeight - 38) {
        pdf.addPage()
        y = margin
      }
      writePdfText(record.title, 12, true)
      writePdfText(`${kindLabels[record.type]} · ${record.createdAt ? formatDate(new Date(record.createdAt)) : 'Unknown date'}${record.deletedAt ? ' · In Trash' : ''}`, 8)
      if (record.publication) writePdfText(`Publication: ${record.publication}`, 8)
      if (record.publishedAt) writePdfText(`Publication date: ${record.publishedAt}`, 8)
      if (record.keyTakeaway) writePdfText(`Main point: ${record.keyTakeaway}`, 9)
      if (record.stickers?.length) writePdfText(`Stickers: ${record.stickers.join(' ')}`, 8)
      if (record.caseId) writePdfText(`Research project: ${projectNames.get(record.caseId) ?? 'Unavailable'}`, 8)
      if (record.tags?.length) writePdfText(`Tags: ${record.tags.join(', ')}`, 8)
      if (record.pinned) writePdfText('Pinned', 8)
      if (record.body) writePdfText(record.body, 9)
      for (const note of record.stickyNotes ?? []) writePdfText(`Sticky note: ${note.text}`, 8)
      if (record.sourceUrl) writePdfText(`Source: ${record.sourceUrl}`, 8)
      if (record.attachment) writePdfText(`Attachment: ${record.attachment.name}`, 8)
      y += 4
    }
    pdf.save(`${filename}.pdf`)
  }

  // Save the signed-in user's nickname to their Firebase profile.
  async function saveNickname(nickname: string) {
    if (!user) throw new Error('You must be signed in to update your nickname.')
    await updateProfile(user, { displayName: nickname })
    setProfileOverride({ uid: user.uid, name: nickname })
  }

  // Ask Firebase to email the signed-in user a secure password reset link.
  async function sendPasswordResetLink() {
    if (!user || !user.email) throw new Error('Password reset is unavailable for this sign-in method.')
    await sendResetEmail(user.email)
  }

  // Open a private stored file through a short-lived signed URL.
  function openAttachment(attachment: WorkspaceAttachment | null) {
    if (!attachment || attachment.provider !== 'supabase' || !attachment.path || !supabase) {
      setError('This attachment is missing its Supabase storage details.')
      return
    }

    const newWindow = window.open('about:blank', '_blank')
    if (!newWindow) {
      setError('Allow pop-ups to open this private attachment.')
      return
    }
    newWindow.opener = null

    void supabase.storage
      .from(supabaseAttachmentBucket)
      .createSignedUrl(attachment.path, 300)
      .then(({ data, error: signedUrlError }) => {
        if (signedUrlError) throw signedUrlError
        newWindow.location.href = data.signedUrl
      })
      .catch((caught: unknown) => {
        newWindow.close()
        setError(`Could not open attachment: ${messageFrom(caught)}`)
      })
  }

  // End the Firebase session and report sign-out failures to the user.
  async function logout() {
    if (!auth) return
    try {
      await signOut(auth)
    } catch (caught) {
      setError(`Could not sign out: ${messageFrom(caught)}`)
    }
  }

  // Route signed-out users to the public site before rendering private records.
  if (authLoading) {
    return <main className="loading-screen"><span className="loading-mark"><BookOpen size={20} /></span><span>Opening your desk…</span></main>
  }
  if (!user || !isFirebaseConfigured) return <AuthScreen theme={theme} onToggleTheme={toggleTheme} />

  const currentHeading = activeCase
    ? activeCase.title
    : page === 'overview' ? 'Dashboard'
      : page === 'journal' ? 'The daily pages'
        : page === 'cases' ? 'Research work'
          : page === 'articles' ? 'Newspaper articles'
            : page === 'pinned' ? 'Pinned items'
              : page === 'calendar' ? 'Your calendar'
                : page === 'trash' ? 'Trash'
                  : 'Settings'
  const relatedRecords = activeCase ? activeRecords
    .filter((record) => record.caseId === activeCase.id && record.type === 'note')
    .sort((a, b) => recordDate(b).getTime() - recordDate(a).getTime()) : []
  const visibleRecords = activeCase
    ? relatedRecords.filter((record) => `${record.title} ${record.body} ${(record.tags ?? []).join(' ')}`.toLowerCase().includes(search.toLowerCase()) && (!selectedTag || record.tags?.includes(selectedTag)))
    : filteredRecords
  const dailyPrompt = dailyPrompts[(today.getFullYear() + today.getMonth() + today.getDate()) % dailyPrompts.length]
  const pageLabels: Record<Page, string> = {
    overview: 'Dashboard',
    journal: 'Daily journal',
    cases: 'Research work',
    articles: 'Newspaper articles',
    pinned: 'Pinned items',
    calendar: 'Calendar',
    trash: 'Trash',
    settings: 'Settings',
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNavOpen ? 'sidebar-open' : ''}`}>
        <div className="sidebar-brand">
          <span className="brand-mark"><BookOpen size={19} /></span>
          <span>shanlog<small>YOUR PRIVATE DESK</small></span>
          <button className="icon-button mobile-close" onClick={() => setMobileNavOpen(false)} aria-label="Close menu"><X size={18} /></button>
        </div>
        <div className="workspace-switch"><span className="workspace-avatar">{initials(user, displayName)}</span><span className="workspace-name">{displayName}<small>Personal workspace</small></span><ChevronDown size={15} /></div>
        <span className="nav-caption">WORKSPACE</span>
        <nav className="main-nav" aria-label="Main navigation">
          <button className={page === 'overview' && !activeCase ? 'nav-item active' : 'nav-item'} onClick={() => navigateToPage('overview')}><LayoutDashboard size={17} /> Dashboard</button>
          <button className={page === 'journal' ? 'nav-item active' : 'nav-item'} onClick={() => navigateToPage('journal')}><BookOpen size={17} /> Daily journal<span className="nav-count">{journal.length}</span></button>
          <button className={page === 'cases' && !activeCase ? 'nav-item active' : 'nav-item'} onClick={() => navigateToPage('cases')}><Folder size={17} /> Research work<span className="nav-count">{cases.length}</span></button>
          <button className={page === 'articles' ? 'nav-item active' : 'nav-item'} onClick={() => navigateToPage('articles')}><Newspaper size={17} /> Newspaper articles<span className="nav-count">{articles.length}</span></button>
          <button className={page === 'pinned' ? 'nav-item active' : 'nav-item'} onClick={() => navigateToPage('pinned')}><Bookmark size={17} /> Pinned</button>
          <button className={page === 'calendar' ? 'nav-item active' : 'nav-item'} onClick={() => navigateToPage('calendar')}><CalendarDays size={17} /> Calendar</button>
          <button className={page === 'trash' ? 'nav-item active' : 'nav-item'} onClick={() => navigateToPage('trash')}><Trash2 size={17} /> Trash<span className="nav-count">{trashedRecords.length}</span></button>
          <button className={page === 'settings' ? 'nav-item active' : 'nav-item'} onClick={() => navigateToPage('settings')}><Settings size={17} /> Settings</button>
        </nav>
        <div className="sidebar-divider" />
        <div className="sidebar-section-heading"><span className="nav-caption">RECENT RESEARCH</span><button aria-label="Create research project" onClick={() => openCreate('case')}><Plus size={15} /></button></div>
        <div className="case-nav-list">
          {cases.slice(0, 4).map((item) => (
            <button key={item.id} className={`case-nav-item ${selectedCase === item.id ? 'case-nav-active' : ''}`} onClick={() => { setSelectedCase(item.id); setPage('cases'); setSearch(''); setMobileNavOpen(false) }}>
              <span className="case-nav-icon"><FolderOpen size={15} /></span><span>{item.title}</span>
            </button>
          ))}
          {!cases.length && <span className="sidebar-empty">Your research will show up here.</span>}
        </div>
        <div className="sidebar-bottom">
          <div className="privacy-card"><span className="privacy-lock"><LockKeyhole size={16} /></span><div><strong>Just for your eyes</strong><small>Your files are private to you.</small></div><ShieldCheck size={15} /></div>
          <button className="profile-button" onClick={() => void logout()}><span className="profile-avatar">{initials(user, displayName)}</span><span className="profile-name">{displayName}<small>Personal account</small></span><LogOut size={16} /></button>
        </div>
      </aside>
      {mobileNavOpen && <button className="sidebar-scrim" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} />}
      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumbs"><button className={`mobile-menu icon-button${mobileNavOpen ? ' is-open' : ''}`} aria-label={mobileNavOpen ? 'Close menu' : 'Open menu'} aria-expanded={mobileNavOpen} onClick={() => setMobileNavOpen((open) => !open)}><span className="menu-lines" aria-hidden="true"><span /><span /><span /></span></button><span>Shanlog</span><span className="crumb-separator">/</span><strong>{readingRecord ? kindLabels[readingRecord.type] : activeCase ? 'Research project' : pageLabels[page]}</strong></div>
          <div className="topbar-actions"><div className="secure-label"><span /> PRIVATE WORKSPACE</div><ThemeToggle theme={theme} onToggle={toggleTheme} />{page !== 'settings' && page !== 'trash' && <button className="button button-primary topbar-create" onClick={() => openCreate(activeCase ? 'note' : page === 'cases' ? 'case' : page === 'articles' ? 'article' : 'journal', activeCase?.id)}><Plus size={17} /> <span>New {activeCase ? 'note' : page === 'cases' ? 'project' : page === 'articles' ? 'article' : 'entry'}</span></button>}</div>
        </header>
        <div className="content-wrap">
          {(operationWarning || error) && <div className="global-error" role="alert"><CircleHelp size={17} /><span>{operationWarning || error}</span><button aria-label="Dismiss error" onClick={() => { setError(''); setOperationWarning('') }}><X size={16} /></button></div>}
          {readingRecord ? (
            <RecordReaderPage
              record={readingRecord}
              caseName={cases.find((item) => item.id === readingRecord.caseId)?.title}
              onBack={() => setReadingRecordId(null)}
              onOpenAttachment={openAttachment}
              onEdit={() => openEdit(readingRecord)}
              onTogglePin={() => requestTogglePin(readingRecord)}
            />
          ) : (
          <>
          <div className="page-heading">
            <div>
              {activeCase && <button className="back-link" onClick={() => setSelectedCase(null)}><ArrowLeft size={14} /> All research</button>}
              <span className="eyebrow">{activeCase ? 'RESEARCH PROJECT' : page === 'settings' ? 'ACCOUNT PREFERENCES' : page === 'journal' ? 'YOUR PERSONAL LOG' : page === 'cases' ? 'RESEARCH & INVESTIGATIONS' : page === 'articles' ? 'CLIPPINGS & SOURCES' : page === 'pinned' ? 'KEEP CLOSE' : page === 'calendar' ? 'A VIEW OF YOUR DAYS' : page === 'trash' ? 'RECENTLY REMOVED' : `GOOD ${today.getHours() < 12 ? 'MORNING' : today.getHours() < 18 ? 'AFTERNOON' : 'EVENING'}`}</span>
              <h1>{currentHeading}<span className="heading-period">.</span></h1>
              <p>{activeCase ? 'A private place for case notes and the details you don’t want to lose.' : page === 'overview' ? 'A little room to think, and a place to keep what matters.' : page === 'journal' ? 'A running record of the days, in your own words.' : page === 'settings' ? 'Manage your Shanlog profile, security, appearance, and exports.' : page === 'articles' ? 'Save article images, publication details, links, and the main point worth remembering.' : page === 'pinned' ? 'Your saved entries and research, all in one place.' : page === 'calendar' ? 'Browse your journal and research by the day they were created.' : page === 'trash' ? 'Restore an item or permanently remove it. Items are cleared after 90 days.' : 'Keep every lead and open question together.'}</p>
            </div>
            {!activeCase && page !== 'settings' && <div className="date-stamp"><span className="date-stamp-label">TODAY IS</span><strong>{formatDate(today, { weekday: 'short', month: 'short', day: 'numeric' })}</strong><span className="date-line" /></div>}
          </div>

          {page === 'overview' && !activeCase && (
            <div className="overview-page">
              <section className="welcome-strip">
                <div className="welcome-spark"><Sparkles size={18} /></div>
                <div><span className="eyebrow">TODAY’S WRITING PROMPT</span><p>{dailyPrompt}</p><small>A small prompt for your next page.</small></div>
                <button className="text-button" onClick={() => openCreate('journal')}>Write a little <ArrowUpRight size={15} /></button>
              </section>
              <section className="stats-grid">
                <div className="stat-card"><span className="stat-icon stat-ink"><BookOpen size={17} /></span><span className="stat-label">JOURNAL ENTRIES</span><strong>{journal.length.toString().padStart(2, '0')}</strong><small>Pages in your daily log</small></div>
                <div className="stat-card"><span className="stat-icon stat-olive"><FolderOpen size={17} /></span><span className="stat-label">RESEARCH PROJECTS</span><strong>{cases.length.toString().padStart(2, '0')}</strong><small>Stories you’re following</small></div>
                <div className="stat-card"><span className="stat-icon stat-sand"><Newspaper size={17} /></span><span className="stat-label">NEWSPAPER ARTICLES</span><strong>{articles.length.toString().padStart(2, '0')}</strong><small>Clippings and sources</small></div>
                <div className="stat-card"><span className="stat-icon stat-notes"><StickyNote size={17} /></span><span className="stat-label">FIELD NOTES</span><strong>{activeRecords.filter((record) => record.type === 'note').length.toString().padStart(2, '0')}</strong><small>Details worth keeping</small></div>
              </section>
              <div className="workspace-preview-grid">
                <DashboardWorkspaceCard
                  title="Daily journal"
                  eyebrow="PERSONAL LOG"
                  count={journal.length}
                  records={journal.slice(0, 3)}
                  icon={<BookOpen size={18} />}
                  emptyMessage="Your journal pages will appear here."
                  createLabel="Write an entry"
                  loading={recordsLoading}
                  onCreate={() => openCreate('journal')}
                  onNavigate={() => navigateToPage('journal')}
                  onOpenRecord={openRecord}
                />
                <DashboardWorkspaceCard
                  title="Research work"
                  eyebrow="PROJECTS"
                  count={cases.length}
                  records={cases.slice(0, 3)}
                  icon={<FolderOpen size={18} />}
                  emptyMessage="Start a project to gather your research."
                  createLabel="New project"
                  loading={recordsLoading}
                  onCreate={() => openCreate('case')}
                  onNavigate={() => navigateToPage('cases')}
                  onOpenRecord={(record) => { setReadingRecordId(null); setSelectedCase(record.id); setSearch(''); setPage('cases') }}
                />
                <DashboardWorkspaceCard
                  title="Newspaper articles"
                  eyebrow="CLIPPINGS & SOURCES"
                  count={articles.length}
                  records={articles.slice(0, 3)}
                  icon={<Newspaper size={18} />}
                  emptyMessage="Save an article to build your clipping desk."
                  createLabel="Save an article"
                  loading={recordsLoading}
                  onCreate={() => openCreate('article')}
                  onNavigate={() => navigateToPage('articles')}
                  onOpenRecord={openRecord}
                />
              </div>
              <section className="bottom-tip"><Clock3 size={15} /><span>Your notes are saved to your private workspace as soon as you add them.</span><span className="bottom-tip-right"><ShieldCheck size={14} /> PRIVATE BY DESIGN</span></section>
            </div>
          )}

          {page === 'journal' && !activeCase && (
            <section className="panel listing-panel">
              <div className="list-toolbar"><div><span className="eyebrow">PERSONAL LOG</span><h2>{journal.length} {journal.length === 1 ? 'entry' : 'entries'}</h2></div><div className="toolbar-right"><TagFilter tags={availableTags} value={selectedTag} onChange={setSelectedTag} /><SearchBox value={search} onChange={setSearch} /></div></div>
              {recordsLoading ? <div className="empty-state">Loading your journal…</div> : visibleRecords.length
                ? <div className="record-list roomy-list">{visibleRecords.map((record) => <RecordRow key={record.id} record={record} onOpenAttachment={openAttachment} onOpenRecord={openRecord} onEdit={openEdit} onDelete={requestDelete} onTogglePin={requestTogglePin} />)}</div>
                : <EmptyState icon={<BookOpen size={21} />} title={search ? 'No entries match that search.' : 'Your journal starts here.'} description={search ? 'Try another word or clear your search.' : 'A few words are enough. Come back whenever you need a page.'} action={search ? undefined : 'Write your first entry'} onAction={() => openCreate('journal')} />}
            </section>
          )}

          {page === 'cases' && !activeCase && (
            <section className="panel listing-panel">
              <div className="list-toolbar"><div><span className="eyebrow">RESEARCH & INVESTIGATIONS</span><h2>{cases.length} {cases.length === 1 ? 'project' : 'projects'}</h2></div><div className="toolbar-right"><TagFilter tags={availableTags} value={selectedTag} onChange={setSelectedTag} /><SearchBox value={search} onChange={setSearch} /><button className="button button-primary" onClick={() => openCreate('case')}><Plus size={16} /> New project</button></div></div>
              {recordsLoading ? <div className="empty-state">Loading your research…</div> : visibleRecords.length
                ? <div className="case-grid">{visibleRecords.map((item) => {
                  const linked = activeRecords.filter((record) => record.caseId === item.id && record.type === 'note')
                  const lastUpdated = [item, ...linked].sort((a, b) => recordDate(b).getTime() - recordDate(a).getTime())[0]
                  return <article className="case-tile" key={item.id}>
                    <button className="case-tile-open" onClick={() => { setSelectedCase(item.id); setSearch('') }}>
                      <span className="tile-top"><span className="case-folder"><FolderOpen size={19} /></span><MoreHorizontal size={18} /></span>
                      <strong>{item.title}</strong>
                      <p>{item.body || 'No background notes yet. Open this file to add details.'}</p>
                      {item.attachment && <InlineImagePreview attachment={item.attachment} compact />}
                      <span className="tile-meta"><span><StickyNote size={14} /> {linked.length} {linked.length === 1 ? 'item' : 'items'}</span><span>Updated {formatDate(recordDate(lastUpdated), { month: 'short', day: 'numeric' })}</span></span>
                    </button>
                    <div className="record-actions">
                      <button className={`icon-button${item.pinned ? ' is-pinned' : ''}`} aria-label={item.pinned ? `Unpin ${item.title}` : `Pin ${item.title}`} aria-pressed={Boolean(item.pinned)} title={item.pinned ? 'Unpin project' : 'Pin project'} onClick={() => requestTogglePin(item)}><Bookmark size={15} fill={item.pinned ? 'currentColor' : 'none'} /></button>
                      <button className="icon-button" aria-label={`Edit ${item.title}`} title="Edit case" onClick={() => openEdit(item)}><Pencil size={15} /></button>
                      <button className="icon-button delete-action" aria-label={`Move ${item.title} to Trash`} title="Move to Trash" onClick={() => requestDelete(item)}><Trash2 size={15} /></button>
                    </div>
                  </article>
                })}</div>
                : <EmptyState icon={<Folder size={21} />} title={search ? 'No projects match that search.' : 'Start a new investigation.'} description={search ? 'Try another word or clear your search.' : 'Build a home for the questions, sources, and details you’re working through.'} action={search ? undefined : 'Create your first project'} onAction={() => openCreate('case')} />}
            </section>
          )}

          {activeCase && (
            <section className="panel case-detail-panel">
              <div className="case-summary"><span className="case-folder large-folder"><FolderOpen size={20} /></span><div><span className="eyebrow">PROJECT OVERVIEW</span>{activeCase.bodyHtml && activeCase.body?.trim() ? <Suspense fallback={<p>{activeCase.body}</p>}><RichTextViewer key={`${activeCase.id}-${activeCase.updatedAt?.toMillis() ?? 0}`} content={activeCase.bodyHtml} ariaLabel={`${activeCase.title} overview`} /></Suspense> : <p>{activeCase.body || 'No background yet. Add a note to start building the picture.'}</p>}{activeCase.attachment && <InlineImagePreview attachment={activeCase.attachment} />}<small>Opened {formatDate(recordDate(activeCase))}</small></div><div className="case-summary-actions"><button className={`button button-quiet${activeCase.pinned ? ' is-pinned' : ''}`} onClick={() => requestTogglePin(activeCase)}><Bookmark size={14} fill={activeCase.pinned ? 'currentColor' : 'none'} /> {activeCase.pinned ? 'Pinned' : 'Pin project'}</button><button className="button button-quiet" onClick={() => openEdit(activeCase)}><Pencil size={14} /> Edit project</button><button className="button button-quiet delete-action" onClick={() => requestDelete(activeCase)}><Trash2 size={14} /> Move to Trash</button></div></div>
              <div className="case-detail-toolbar"><div><span className="eyebrow">THE EVIDENCE BOARD</span><h2>{relatedRecords.length} {relatedRecords.length === 1 ? 'note' : 'notes'}</h2></div><div className="toolbar-right"><TagFilter tags={availableTags} value={selectedTag} onChange={setSelectedTag} /><SearchBox value={search} onChange={setSearch} placeholder="Search this project…" /><button className="button button-primary" onClick={() => openCreate('note', activeCase.id)}><Plus size={16} /> Add note</button></div></div>
              {visibleRecords.length ? <div className="record-list roomy-list">{visibleRecords.map((record) => <RecordRow key={record.id} record={record} onOpenAttachment={openAttachment} onOpenRecord={openRecord} onEdit={openEdit} onDelete={requestDelete} onTogglePin={requestTogglePin} />)}</div> : <EmptyState icon={<FileText size={21} />} title={search ? 'Nothing matches that search.' : 'No details gathered yet.'} description={search ? 'Try another word or clear your search.' : 'Add a note to this research project. Newspaper articles have their own workspace.'} action={search ? undefined : 'Add a case note'} onAction={() => openCreate('note', activeCase.id)} />}
            </section>
          )}
          {page === 'articles' && !activeCase && (
            <section className="panel listing-panel article-workspace">
              <div className="list-toolbar"><div><span className="eyebrow">CLIPPINGS & SOURCES</span><h2>{articles.length} {articles.length === 1 ? 'article' : 'articles'}</h2></div><div className="toolbar-right"><TagFilter tags={availableTags} value={selectedTag} onChange={setSelectedTag} /><SearchBox value={search} onChange={setSearch} placeholder="Search articles…" /></div></div>
              {recordsLoading ? <div className="empty-state">Loading your articles…</div> : visibleRecords.length
                ? <div className="article-grid">{visibleRecords.map((record) => <ArticleCard key={record.id} record={record} onOpenAttachment={openAttachment} onOpenRecord={openRecord} onEdit={openEdit} onDelete={requestDelete} onTogglePin={requestTogglePin} />)}</div>
                : <EmptyState icon={<Newspaper size={21} />} title={search ? 'No articles match that search.' : 'Your clipping desk is ready.'} description={search ? 'Try another word or clear your search.' : 'Save a newspaper clipping with its image, source, and key takeaway.'} action={search ? undefined : 'Add your first article'} onAction={() => openCreate('article')} />}
            </section>
          )}
          {page === 'pinned' && !activeCase && (
            <section className="panel listing-panel">
              <div className="list-toolbar"><div><span className="eyebrow">SAVED FOR LATER</span><h2>{activeRecords.filter((record) => record.pinned).length} pinned</h2></div><div className="toolbar-right"><TagFilter tags={availableTags} value={selectedTag} onChange={setSelectedTag} /><SearchBox value={search} onChange={setSearch} /></div></div>
              {visibleRecords.length ? <div className="record-list roomy-list">{visibleRecords.map((record) => <RecordRow key={record.id} record={record} caseName={cases.find((item) => item.id === record.caseId)?.title} onOpenAttachment={openAttachment} onOpenRecord={openRecord} onEdit={openEdit} onDelete={requestDelete} onTogglePin={requestTogglePin} />)}</div> : <EmptyState icon={<Bookmark size={21} />} title="Nothing pinned yet." description="Use the bookmark button on an entry or research project to keep it close." />}
            </section>
          )}
          {page === 'calendar' && !activeCase && <CalendarView records={activeRecords} onOpenAttachment={openAttachment} onOpenRecord={openRecord} onEdit={openEdit} onDelete={requestDelete} onTogglePin={requestTogglePin} />}
          {page === 'trash' && !activeCase && (
            <section className="panel listing-panel">
              <div className="list-toolbar"><div><span className="eyebrow">90-DAY RETENTION</span><h2>{trashedRecords.length} {trashedRecords.length === 1 ? 'item' : 'items'}</h2></div><p className="trash-retention">Items are removed after 90 days. Cleanup runs while Shanlog is open; if it’s closed, cleanup runs on the next sync.</p></div>
              {trashedRecords.length ? <div className="record-list roomy-list">{trashedRecords.map((record) => <TrashRecordRow key={record.id} record={record} onRestore={() => void restoreRecord(record).catch((caught: unknown) => setError(`Could not restore record: ${messageFrom(caught)}`))} onDelete={() => {
                if (!window.confirm(`Permanently delete "${record.title}"? This cannot be undone.`)) return
                void permanentlyDeleteRecord(record).catch((caught: unknown) => setError(`Could not permanently delete record: ${messageFrom(caught)}`))
              }} />)}</div> : <EmptyState icon={<Trash2 size={21} />} title="Trash is empty." description="Items you move to Trash will stay here for 90 days so you can restore them." />}
            </section>
          )}
          {page === 'settings' && <SettingsPage nickname={profileOverride?.uid === user.uid ? profileOverride.name : user.displayName || ''} theme={theme} user={user} onSaveNickname={saveNickname} onToggleTheme={toggleTheme} onSendPasswordReset={sendPasswordResetLink} onExport={exportWorkspace} />}
          </>
          )}
          <footer className="main-footer"><span>SHANLOG &nbsp;·&nbsp; YOUR PRIVATE SPACE</span><span>Made for noticing.</span></footer>
        </div>
      </main>
      {creating && <CreateRecordModal initialType={createType} initialRecord={editingRecord ?? undefined} initialCaseId={createCaseId} onClose={() => { setCreating(false); setEditingRecord(null); setCreateCaseId('') }} onSave={saveRecord} />}
    </div>
  )
}

// Shared search and tag-filter controls for workspace lists.
function SearchBox({ value, onChange, placeholder = 'Search your desk…' }: { value: string; onChange: (value: string) => void; placeholder?: string }) {
  return <label className="search-box"><Search size={16} /><input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} /></label>
}

function TagFilter({ tags, value, onChange }: { tags: string[]; value: string; onChange: (tag: string) => void }) {
  return (
    <label className="tag-filter"><Tag size={14} /><select aria-label="Filter by tag" value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">All tags</option>
      {tags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
    </select></label>
  )
}

function DashboardWorkspaceCard({
  title,
  eyebrow,
  count,
  records,
  icon,
  emptyMessage,
  createLabel,
  loading,
  onCreate,
  onNavigate,
  onOpenRecord,
}: {
  title: string
  eyebrow: string
  count: number
  records: WorkspaceRecord[]
  icon: ReactNode
  emptyMessage: string
  createLabel: string
  loading: boolean
  onCreate: () => void
  onNavigate: () => void
  onOpenRecord: (record: WorkspaceRecord) => void
}) {
  return (
    <section className="panel dashboard-workspace-card">
      <header className="dashboard-workspace-header">
        <span className="dashboard-workspace-icon">{icon}</span>
        <div><span className="eyebrow">{eyebrow} · {count}</span><h2>{title}</h2></div>
        <button className="icon-button" aria-label={`View all ${title}`} onClick={onNavigate}><ArrowUpRight size={16} /></button>
      </header>
      {loading
        ? <p className="dashboard-workspace-empty">Loading your workspace…</p>
        : records.length
          ? <div className="dashboard-entry-list">
            {records.map((record) => {
              const summary = record.type === 'article' ? record.keyTakeaway || record.body : record.body
              return (
                <button className="dashboard-entry" key={record.id} onClick={() => onOpenRecord(record)}>
                  <span className="dashboard-entry-copy">
                    <strong>{record.title}</strong>
                    <span>{summary || 'Open to see the details you saved.'}</span>
                    <small>{formatDate(recordDate(record), { month: 'short', day: 'numeric' })}</small>
                  </span>
                  <ArrowUpRight size={14} />
                </button>
              )
            })}
          </div>
          : <p className="dashboard-workspace-empty">{emptyMessage}</p>}
      <footer className="dashboard-workspace-actions">
        <button className="subtle-link" onClick={onNavigate}>View workspace <ArrowUpRight size={14} /></button>
        <button className="dashboard-create-button" onClick={onCreate}><Plus size={14} /> {createLabel}</button>
      </footer>
    </section>
  )
}

function RecordReaderPage({
  record,
  caseName,
  onBack,
  onOpenAttachment,
  onEdit,
  onTogglePin,
}: {
  record: WorkspaceRecord
  caseName?: string
  onBack: () => void
  onOpenAttachment: (attachment: WorkspaceAttachment | null) => void
  onEdit: () => void
  onTogglePin: () => void
}) {
  const date = recordDate(record)
  const hasBody = Boolean(record.body?.trim())
  const publishedDate = record.publishedAt ? new Date(`${record.publishedAt}T12:00:00`) : null
  const publishedDateLabel = publishedDate && !Number.isNaN(publishedDate.getTime())
    ? formatDate(publishedDate, { month: 'long', day: 'numeric', year: 'numeric' })
    : record.publishedAt

  return (
    <article className={`record-reader record-reader-${record.type}`}>
      <button className="back-link reader-back-link" onClick={onBack}><ArrowLeft size={14} /> Back to {kindLabels[record.type]}</button>
      <div className="record-reader-toolbar">
        <span className="eyebrow">{kindLabels[record.type]}{caseName ? ` · ${caseName}` : ''}</span>
        <div className="record-reader-actions">
          <button className={`button button-quiet${record.pinned ? ' is-pinned' : ''}`} onClick={onTogglePin} aria-pressed={Boolean(record.pinned)}><Bookmark size={14} fill={record.pinned ? 'currentColor' : 'none'} /> {record.pinned ? 'Pinned' : 'Pin'}</button>
          <button className="button button-quiet" onClick={onEdit}><Pencil size={14} /> Edit</button>
        </div>
      </div>
      <header className="record-reader-header">
        <span className={`record-icon record-${record.type}`}>{record.type === 'journal' ? <BookOpen size={18} /> : record.type === 'article' ? <Newspaper size={18} /> : record.type === 'case' ? <FolderOpen size={18} /> : <StickyNote size={18} />}</span>
        <h1>{record.title}</h1>
        <div className="record-reader-meta">
          <span>{formatDate(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</span>
          {record.type === 'article' && record.publication && <><span className="meta-dot">·</span><span>{record.publication}</span></>}
          {record.type === 'article' && publishedDateLabel && <><span className="meta-dot">·</span><span>Published {publishedDateLabel}</span></>}
        </div>
      </header>
      {record.type === 'article' && record.keyTakeaway && (
        <section className="reader-takeaway"><span>THE MAIN POINT</span><p>{record.keyTakeaway}</p></section>
      )}
      {record.attachment && (
        <section className="reader-attachment" aria-label="Attached file">
          {record.attachment.contentType.startsWith('image/')
            ? <InlineImagePreview attachment={record.attachment} />
            : record.attachment.provider === 'supabase'
              ? <button className="attachment-chip" type="button" onClick={() => onOpenAttachment(record.attachment)}><FileImage size={15} /><span>{record.attachment.name}</span><ArrowUpRight size={14} /></button>
              : <a className="attachment-chip" href={record.attachment.url} target="_blank" rel="noreferrer"><FileImage size={15} /><span>{record.attachment.name}</span><ArrowUpRight size={14} /></a>}
        </section>
      )}
      <section className="record-reader-body" aria-label="Entry content">
        {record.bodyHtml && hasBody
          ? <Suspense fallback={<p className="reader-loading">Opening formatted entry…</p>}><RichTextViewer key={record.id} content={record.bodyHtml} ariaLabel={`${record.title} content`} /></Suspense>
          : hasBody
            ? <p className="reader-plain-content">{record.body}</p>
            : <p className="reader-empty-content">This entry has no written content yet.</p>}
        {record.stickyNotes?.length ? (
          <section className="reader-sticky-notes">
            <span className="eyebrow">STICKY NOTES</span>
            <div>
              {record.stickyNotes.map((note) => (
                <article
                  key={note.id}
                  className={note.position ? 'sticky-note-positioned' : ''}
                  style={{
                    backgroundColor: note.color,
                    ...(note.position
                      ? { left: `${note.position.x}px`, top: `${note.position.y}px` }
                      : {}),
                    ...(note.size
                      ? { width: `${note.size.width}px`, height: `${note.size.height}px` }
                      : {}),
                  }}
                >
                  <StickyNote size={15} /><p>{note.text}</p>
                </article>
              ))}
            </div>
          </section>
        ) : null}
      </section>
      {record.stickers?.length ? <div className="reader-stickers" aria-label="Stickers">{record.stickers.map((sticker, index) => <span key={`${sticker}-${index}`}>{sticker}</span>)}</div> : null}
      {record.tags?.length ? <div className="record-tags reader-tags">{record.tags.map((tag) => <span className="record-tag" key={tag}>{tag}</span>)}</div> : null}
      {record.type === 'article' && record.sourceUrl && <a className="reader-source-link" href={record.sourceUrl} target="_blank" rel="noreferrer"><Link2 size={14} /> Read the original article <ArrowUpRight size={14} /></a>}
    </article>
  )
}

// Display clipping metadata, takeaway, image, and article actions.
function ArticleCard({
  record,
  onOpenAttachment,
  onOpenRecord,
  onEdit,
  onDelete,
  onTogglePin,
}: {
  record: WorkspaceRecord
  onOpenAttachment: (attachment: WorkspaceAttachment | null) => void
  onOpenRecord: (record: WorkspaceRecord) => void
  onEdit: (record: WorkspaceRecord) => void
  onDelete: (record: WorkspaceRecord) => void
  onTogglePin: (record: WorkspaceRecord) => void
}) {
  const publishedDate = record.publishedAt
    ? new Date(`${record.publishedAt}T12:00:00`)
    : null
  const publishedDateLabel = publishedDate && !Number.isNaN(publishedDate.getTime())
    ? formatDate(publishedDate, { month: 'short', day: 'numeric', year: 'numeric' })
    : record.publishedAt

  return (
    <article className="article-card">
      <div className="article-image-panel">
        {record.attachment?.contentType.startsWith('image/')
          ? <InlineImagePreview attachment={record.attachment} />
          : <span className="article-image-placeholder"><Newspaper size={26} /><small>{record.attachment ? 'Clipping attached' : 'No image added'}</small></span>}
      </div>
      <div className="article-card-content">
        <div className="article-publication-line"><span>{record.publication || 'Newspaper article'}</span>{publishedDateLabel && <><span className="meta-dot">·</span><span>{publishedDateLabel}</span></>}</div>
        <h3><button className="article-card-title" type="button" onClick={() => onOpenRecord(record)}>{record.title}<ArrowUpRight size={16} /></button></h3>
        {record.keyTakeaway && <div className="article-key-takeaway"><span>MAIN POINT</span><p>{record.keyTakeaway}</p></div>}
        {record.body && <p className="article-notes">{record.body}</p>}
        {record.sourceUrl && <a className="article-source-link" href={record.sourceUrl} target="_blank" rel="noreferrer"><Link2 size={13} /> Read source article <ArrowUpRight size={13} /></a>}
        {record.attachment?.external && <a className="article-source-link" href={record.attachment.url} target="_blank" rel="noreferrer"><FileImage size={13} /> Open shared clipping <ArrowUpRight size={13} /></a>}
        {record.attachment?.provider === 'supabase' && <button className="article-source-link" type="button" onClick={() => onOpenAttachment(record.attachment)}><FileImage size={13} /> Open saved clipping <ArrowUpRight size={13} /></button>}
        {record.tags?.length ? <div className="record-tags">{record.tags.map((tag) => <span className="record-tag" key={tag}>{tag}</span>)}</div> : null}
      </div>
      <div className="record-actions article-card-actions">
        <button className={`icon-button${record.pinned ? ' is-pinned' : ''}`} aria-label={record.pinned ? `Unpin ${record.title}` : `Pin ${record.title}`} aria-pressed={Boolean(record.pinned)} title={record.pinned ? 'Unpin article' : 'Pin article'} onClick={() => onTogglePin(record)}><Bookmark size={14} fill={record.pinned ? 'currentColor' : 'none'} /></button>
        <button className="icon-button" aria-label={`Edit ${record.title}`} title="Edit article" onClick={() => onEdit(record)}><Pencil size={14} /></button>
        <button className="icon-button delete-action" aria-label={`Move ${record.title} to Trash`} title="Move to Trash" onClick={() => onDelete(record)}><Trash2 size={14} /></button>
      </div>
    </article>
  )
}

// Browse records by creation date and select a day to view its entries.
function CalendarView({
  records,
  onOpenAttachment,
  onOpenRecord,
  onEdit,
  onDelete,
  onTogglePin,
}: {
  records: WorkspaceRecord[]
  onOpenAttachment: (attachment: WorkspaceAttachment | null) => void
  onOpenRecord: (record: WorkspaceRecord) => void
  onEdit: (record: WorkspaceRecord) => void
  onDelete: (record: WorkspaceRecord) => void
  onTogglePin: (record: WorkspaceRecord) => void
}) {
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1))
  const [selectedDate, setSelectedDate] = useState(() => dateKey(new Date()))
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const offset = new Date(month.getFullYear(), month.getMonth(), 1).getDay()
  const days = Array.from({ length: 42 }, (_, index) => {
    const day = index - offset + 1
    return day > 0 && day <= daysInMonth ? day : null
  })
  const recordCounts = new Map<string, number>()
  for (const record of records) {
    const key = dateKey(recordDate(record))
    recordCounts.set(key, (recordCounts.get(key) ?? 0) + 1)
  }
  const selectedRecords = records
    .filter((record) => dateKey(recordDate(record)) === selectedDate)
    .sort((a, b) => recordDate(b).getTime() - recordDate(a).getTime())
  const monthLabel = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' }).format(month)

  function changeMonth(amount: number) {
    setMonth((current) => new Date(current.getFullYear(), current.getMonth() + amount, 1))
  }

  return (
    <section className="panel listing-panel calendar-panel">
      <div className="calendar-toolbar">
        <div><span className="eyebrow">YOUR RECORDS</span><h2>{monthLabel}</h2></div>
        <div className="calendar-navigation">
          <button className="icon-button" aria-label="Previous month" onClick={() => changeMonth(-1)}><ChevronLeft size={17} /></button>
          <button className="button button-quiet" onClick={() => { const today = new Date(); setMonth(new Date(today.getFullYear(), today.getMonth(), 1)); setSelectedDate(dateKey(today)) }}>Today</button>
          <button className="icon-button" aria-label="Next month" onClick={() => changeMonth(1)}><ChevronRight size={17} /></button>
        </div>
      </div>
      <div className="calendar-grid" role="grid" aria-label={monthLabel}>
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((weekday) => <span className="calendar-weekday" role="columnheader" key={weekday}>{weekday}</span>)}
        {days.map((day, index) => {
          if (!day) return <span className="calendar-day calendar-day-empty" role="gridcell" key={`empty-${index}`} />
          const date = new Date(month.getFullYear(), month.getMonth(), day)
          const key = dateKey(date)
          const count = recordCounts.get(key) ?? 0
          const isToday = key === dateKey(new Date())
          return <button className={`calendar-day${key === selectedDate ? ' calendar-day-selected' : ''}${isToday ? ' calendar-day-today' : ''}`} role="gridcell" aria-pressed={key === selectedDate} aria-label={`${formatDate(date, { weekday: 'long', month: 'long', day: 'numeric' })}${count ? `, ${count} records` : ''}`} key={key} onClick={() => setSelectedDate(key)}>
            <span>{day}</span>{count > 0 && <small>{count} {count === 1 ? 'entry' : 'entries'}</small>}
          </button>
        })}
      </div>
      <div className="calendar-records">
        <div className="calendar-record-heading"><span className="eyebrow">SELECTED DAY</span><h3>{formatDate(new Date(`${selectedDate}T12:00:00`), { weekday: 'long', month: 'long', day: 'numeric' })}</h3></div>
        {selectedRecords.length
          ? <div className="record-list roomy-list">{selectedRecords.map((record) => <RecordRow key={record.id} record={record} onOpenAttachment={onOpenAttachment} onOpenRecord={onOpenRecord} onEdit={onEdit} onDelete={onDelete} onTogglePin={onTogglePin} />)}</div>
          : <p className="calendar-empty">No entries were created on this day.</p>}
      </div>
    </section>
  )
}

// Show a trashed item with restore and permanent-delete actions.
function TrashRecordRow({ record, onRestore, onDelete }: { record: WorkspaceRecord; onRestore: () => void; onDelete: () => void }) {
  return (
    <article className="record-row trash-record-row">
      <span className={`record-icon record-${record.type}`}><Trash2 size={16} /></span>
      <div className="record-copy">
        <div className="record-title-line"><strong>{record.title}</strong></div>
        <p>{record.body || (record.attachment ? record.attachment.name : 'No additional notes.')}</p>
        <div className="record-meta"><span>{kindLabels[record.type]}</span><span className="meta-dot">·</span><span>Trashed {record.deletedAt ? formatDate(record.deletedAt.toDate(), { month: 'short', day: 'numeric', year: 'numeric' }) : 'recently'}</span></div>
        {record.tags?.length ? <div className="record-tags">{record.tags.map((tag) => <span className="record-tag" key={tag}>{tag}</span>)}</div> : null}
      </div>
      <div className="trash-actions">
        <button className="button button-quiet" onClick={onRestore}><RotateCcw size={14} /> Restore</button>
        <button className="icon-button delete-action" aria-label={`Permanently delete ${record.title}`} title="Delete permanently" onClick={onDelete}><Trash2 size={15} /></button>
      </div>
    </article>
  )
}

// Shared journal/research row with metadata, attachment, pin, edit, and Trash actions.
function RecordRow({
  record,
  caseName,
  onOpenAttachment,
  onOpenRecord,
  onEdit,
  onDelete,
  onTogglePin,
}: {
  record: WorkspaceRecord
  caseName?: string
  onOpenAttachment: (attachment: WorkspaceAttachment | null) => void
  onOpenRecord?: (record: WorkspaceRecord) => void
  onEdit: (record: WorkspaceRecord) => void
  onDelete: (record: WorkspaceRecord) => void
  onTogglePin: (record: WorkspaceRecord) => void
}) {
  const date = recordDate(record)
  const icon = record.type === 'journal' ? <BookOpen size={16} /> : record.type === 'article' ? <Globe2 size={16} /> : record.type === 'case' ? <FolderOpen size={16} /> : <StickyNote size={16} />
  return (
    <article className="record-row">
      <span className={`record-icon record-${record.type}`}>{icon}</span>
      <div className="record-copy"><div className="record-title-line"><button className="record-open-title" type="button" aria-label={`Open ${record.title}`} onClick={() => onOpenRecord ? onOpenRecord(record) : onEdit(record)}><strong>{record.title}</strong><ArrowUpRight size={13} /></button>{record.type === 'article' && record.sourceUrl && <a className="source-link" href={record.sourceUrl} target="_blank" rel="noreferrer" aria-label="Open source article"><Link2 size={13} /></a>}</div><p>{record.body || (record.attachment ? record.attachment.name : 'No additional notes.')}</p>{record.attachment && <InlineImagePreview attachment={record.attachment} />}<div className="record-meta"><span>{kindLabels[record.type]}</span>{caseName && <><span className="meta-dot">·</span><span>{caseName}</span></>}<span className="meta-dot">·</span><span>{formatDate(date, { month: 'short', day: 'numeric' })}</span></div>{record.tags?.length ? <div className="record-tags">{record.tags.map((tag) => <span className="record-tag" key={tag}>{tag}</span>)}</div> : null}</div>
      {record.attachment?.provider === 'supabase'
        ? <button className="attachment-chip" type="button" onClick={() => onOpenAttachment(record.attachment)}><FileImage size={14} /><span>{record.attachment.name}</span><ArrowDownLeft size={13} /></button>
        : record.attachment && <a className="attachment-chip" href={record.attachment.url} target="_blank" rel="noreferrer">{record.attachment.external ? <Link2 size={14} /> : <FileImage size={14} />}<span>{record.attachment.name}</span><ArrowDownLeft size={13} /></a>}
      <span className="record-date">{formatDate(date, { month: 'short', day: 'numeric' })}</span>
      <div className="record-actions">
        <button className={`icon-button${record.pinned ? ' is-pinned' : ''}`} aria-label={record.pinned ? `Unpin ${record.title}` : `Pin ${record.title}`} aria-pressed={Boolean(record.pinned)} title={record.pinned ? 'Unpin entry' : 'Pin entry'} onClick={() => onTogglePin(record)}><Bookmark size={14} fill={record.pinned ? 'currentColor' : 'none'} /></button>
        <button className="icon-button" aria-label={`Edit ${record.title}`} title="Edit entry" onClick={() => onEdit(record)}><Pencil size={14} /></button>
        <button className="icon-button delete-action" aria-label={`Move ${record.title} to Trash`} title="Move to Trash" onClick={() => onDelete(record)}><Trash2 size={14} /></button>
      </div>
    </article>
  )
}

// Load inline images from a link or a short-lived private-storage URL.
function InlineImagePreview({ attachment, compact = false }: { attachment: WorkspaceAttachment; compact?: boolean }) {
  const [src, setSrc] = useState('')
  const [error, setError] = useState('')
  const isImage = attachment.contentType.startsWith('image/')

  useEffect(() => {
    let active = true
    setSrc('')
    setError('')
    if (!isImage) return () => { active = false }

    async function loadImage() {
      try {
        if (attachment.provider !== 'supabase') {
          if (attachment.url) setSrc(attachment.url)
          return
        }
        if (!supabase || !attachment.path) throw new Error('Supabase file details are missing.')
        const { data, error: signedUrlError } = await supabase.storage
          .from(supabaseAttachmentBucket)
          .createSignedUrl(attachment.path, 300)
        if (signedUrlError) throw signedUrlError
        if (active) setSrc(data.signedUrl)
      } catch (caught) {
        if (active) setError(messageFrom(caught))
      }
    }

    void loadImage()
    return () => { active = false }
  }, [attachment.contentType, attachment.path, attachment.provider, attachment.url, isImage])

  if (!isImage) return null
  if (error) return <span className="attachment-preview-status" role="status">Image preview unavailable: {error}</span>
  if (!src) return <span className="attachment-preview-status" role="status">Loading image preview…</span>
  return <img className={`attachment-preview${compact ? ' attachment-preview-compact' : ''}`} src={src} alt={attachment.name} loading="lazy" />
}

// Consistent empty-state message with an optional next-step button.
function EmptyState({ icon, title, description, action, onAction }: { icon: ReactNode; title: string; description: string; action?: string; onAction?: () => void }) {
  return <div className="empty-state"><span className="empty-icon">{icon}</span><strong>{title}</strong><p>{description}</p>{action && onAction && <button className="button button-quiet" onClick={onAction}><Plus size={15} /> {action}</button>}</div>
}

export default App
