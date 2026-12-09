import {
  SPARK_STORAGE_LIMIT_BYTES,
  SPARK_TRAFFIC_LIMIT_BYTES,
  emailToRtdbKey,
  rtdbKeyToEmail,
} from "./notes-config"
import type { PlayerProfile, StorageSummary } from "./types"
import {
  STORAGE_MANUAL_COOLDOWN_MS,
  formatBytesRu,
  formatFirebaseError,
  isPermissionDeniedError,
} from "./utils"

export function openNicknamesModal(opts: {
  appEl: HTMLElement
  players: PlayerProfile[]
  nicknames: Record<string, string>
  onSaveNickname: (email: string, nickname: string) => Promise<void>
  onClose: () => void
}): HTMLElement {
  const overlay = document.createElement("div")
  overlay.className = "hd-notes-modal-backdrop"
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) opts.onClose()
  })

  const modal = document.createElement("div")
  modal.className = "hd-notes-modal"

  const header = document.createElement("div")
  header.className = "hd-notes-modal-head"

  const title = document.createElement("h3")
  title.textContent = "Ники участников"

  const closeBtn = document.createElement("button")
  closeBtn.type = "button"
  closeBtn.className = "hd-notes-btn hd-notes-btn--ghost hd-notes-btn--sm"
  closeBtn.textContent = "Закрыть"
  closeBtn.addEventListener("click", () => opts.onClose())

  header.append(title, closeBtn)

  const hint = document.createElement("p")
  hint.className = "hd-notes-modal-hint"
  hint.textContent =
    "Ники сохраняются только внутри приватной базы Firebase (notes/nicknames) и не попадают в код на GitHub."

  const rowsWrap = document.createElement("div")
  rowsWrap.className = "hd-notes-nick-rows"

  const errBox = document.createElement("div")
  errBox.className = "hd-notes-gate-error"
  errBox.style.display = "none"
  errBox.style.marginTop = "0"

  const showErr = (msg: string) => {
    errBox.textContent = msg
    errBox.style.display = msg ? "block" : "none"
  }

  const renderRows = () => {
    rowsWrap.innerHTML = ""
    const entries = new Map<string, { email: string; current: string }>()

    for (const p of opts.players) {
      if (!p.email) continue
      const key = emailToRtdbKey(p.email)
      entries.set(key, {
        email: p.email,
        current: opts.nicknames[key] || p.displayName || "",
      })
    }
    for (const [key, nick] of Object.entries(opts.nicknames)) {
      if (!entries.has(key)) {
        entries.set(key, { email: rtdbKeyToEmail(key), current: nick })
      }
    }

    if (entries.size === 0) {
      const empty = document.createElement("div")
      empty.className = "hd-notes-empty-list"
      empty.textContent = "Пока нет записей. Добавьте почту и ник ниже."
      rowsWrap.appendChild(empty)
    }

    entries.forEach(({ email, current }) => {
      const row = document.createElement("div")
      row.className = "hd-notes-nick-row"

      const mailSpan = document.createElement("span")
      mailSpan.className = "hd-notes-nick-email"
      mailSpan.textContent = email
      mailSpan.title = email

      const input = document.createElement("input")
      input.type = "text"
      input.className = "hd-notes-nick-input"
      input.value = current
      input.placeholder = "Ник"

      const saveBtn = document.createElement("button")
      saveBtn.type = "button"
      saveBtn.className = "hd-notes-btn hd-notes-btn--primary hd-notes-btn--sm"
      saveBtn.textContent = "Сохранить"
      saveBtn.addEventListener("click", async () => {
        showErr("")
        saveBtn.disabled = true
        try {
          await opts.onSaveNickname(email, input.value)
          saveBtn.textContent = "Готово"
          window.setTimeout(() => {
            saveBtn.textContent = "Сохранить"
            saveBtn.disabled = false
          }, 900)
        } catch (err) {
          showErr(formatFirebaseError(err))
          saveBtn.disabled = false
        }
      })

      row.append(mailSpan, input, saveBtn)
      rowsWrap.appendChild(row)
    })
  }

  renderRows()

  const addForm = document.createElement("div")
  addForm.className = "hd-notes-nick-add"

  const addEmail = document.createElement("input")
  addEmail.type = "email"
  addEmail.className = "hd-notes-nick-input"
  addEmail.placeholder = "email@gmail.com"

  const addNick = document.createElement("input")
  addNick.type = "text"
  addNick.className = "hd-notes-nick-input"
  addNick.placeholder = "Ник участника"

  const addBtn = document.createElement("button")
  addBtn.type = "button"
  addBtn.className = "hd-notes-btn hd-notes-btn--sm"
  addBtn.textContent = "Добавить"
  addBtn.addEventListener("click", async () => {
    const email = addEmail.value.trim()
    const nick = addNick.value.trim()
    if (!email || !nick) return
    showErr("")
    addBtn.disabled = true
    try {
      await opts.onSaveNickname(email, nick)
      addEmail.value = ""
      addNick.value = ""
      renderRows()
    } catch (err) {
      showErr(formatFirebaseError(err))
    } finally {
      addBtn.disabled = false
    }
  })

  addForm.append(addEmail, addNick, addBtn)
  modal.append(header, hint, errBox, rowsWrap, addForm)
  overlay.appendChild(modal)
  opts.appEl.appendChild(overlay)
  return overlay
}

export function openStorageModal(opts: {
  appEl: HTMLElement
  getSummary: () => StorageSummary | null
  refreshSummary: (force: boolean) => Promise<StorageSummary | null>
  isStillActive: (overlay: HTMLElement) => boolean
  onClose: () => void
}): HTMLElement {
  const overlay = document.createElement("div")
  overlay.className = "hd-notes-modal-backdrop"
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) opts.onClose()
  })

  const modal = document.createElement("div")
  modal.className = "hd-notes-modal"

  const header = document.createElement("div")
  header.className = "hd-notes-modal-head"

  const title = document.createElement("h3")
  title.textContent = "Хранилище и трафик Firebase (Spark)"

  const closeBtn = document.createElement("button")
  closeBtn.type = "button"
  closeBtn.className = "hd-notes-btn hd-notes-btn--ghost hd-notes-btn--sm"
  closeBtn.textContent = "Закрыть"
  closeBtn.addEventListener("click", () => opts.onClose())
  header.append(title, closeBtn)

  const body = document.createElement("div")
  body.className = "hd-notes-storage-body"

  const errBox = document.createElement("div")
  errBox.className = "hd-notes-gate-error"
  errBox.style.display = "none"
  errBox.style.marginTop = "0"

  const meterWrap = document.createElement("div")
  meterWrap.className = "hd-notes-storage-meter"

  const meterTop = document.createElement("div")
  meterTop.className = "hd-notes-storage-top"

  const meterFillWrap = document.createElement("div")
  meterFillWrap.className = "hd-notes-storage-track"
  const meterFill = document.createElement("div")
  meterFill.className = "hd-notes-storage-fill"
  meterFillWrap.appendChild(meterFill)

  const breakdown = document.createElement("div")
  breakdown.className = "hd-notes-storage-meta"

  meterWrap.append(meterTop, meterFillWrap, breakdown)

  const trafficWrap = document.createElement("div")
  trafficWrap.className = "hd-notes-storage-meter"

  const trafficTop = document.createElement("div")
  trafficTop.className = "hd-notes-storage-top"

  const trafficFillWrap = document.createElement("div")
  trafficFillWrap.className = "hd-notes-storage-track"
  const trafficFill = document.createElement("div")
  trafficFill.className = "hd-notes-storage-fill"
  trafficFillWrap.appendChild(trafficFill)

  const trafficMeta = document.createElement("div")
  trafficMeta.className = "hd-notes-storage-meta"

  trafficWrap.append(trafficTop, trafficFillWrap, trafficMeta)

  const quotaHint = document.createElement("p")
  quotaHint.className = "hd-notes-modal-hint"
  quotaHint.textContent =
    "Лимиты бесплатного Spark: 1 ГБ в БД, 10 ГБ/мес трафика, 100 одновременных подключений. Счётчик трафика считает объём скачанных участниками заметок/досок/курсоров (с учётом служебных заголовков Firebase в консоли может быть на ~10–20% больше). Данные кэшируются на 5 мин и не спамят БД."

  const footer = document.createElement("div")
  footer.className = "hd-notes-storage-footer"

  const updatedLabel = document.createElement("span")
  updatedLabel.className = "hd-notes-modal-hint"

  const refreshBtn = document.createElement("button")
  refreshBtn.type = "button"
  refreshBtn.className = "hd-notes-btn hd-notes-btn--sm"
  refreshBtn.textContent = "Обновить"

  footer.append(updatedLabel, refreshBtn)

  const renderStats = (summary: StorageSummary | null) => {
    if (!summary) {
      meterTop.textContent = "Загрузка оценки..."
      meterFill.style.width = "0%"
      breakdown.textContent = ""
      trafficTop.textContent = "Трафик за месяц: загрузка..."
      trafficFill.style.width = "0%"
      trafficMeta.textContent = ""
      updatedLabel.textContent = ""
      return
    }
    const pct = Math.min(100, (summary.totalBytes / SPARK_STORAGE_LIMIT_BYTES) * 100)
    const pctText = pct > 0 && pct < 0.01 ? "<0.01%" : `${pct.toFixed(2)}%`
    meterTop.textContent = `Хранилище: ${formatBytesRu(summary.totalBytes)} из 1 ГБ (${pctText})`
    meterFill.style.width = `${Math.max(summary.totalBytes > 0 ? 1.5 : 0, pct)}%`
    meterFill.dataset.level = pct >= 85 ? "danger" : pct >= 60 ? "warn" : "ok"
    breakdown.textContent = `Учтено страниц/досок: ${summary.docCount} · Общие: ${formatBytesRu(summary.sharedBytes)} · Личные: ${formatBytesRu(summary.personalBytes)}`

    const tPct = Math.min(100, (summary.monthlyTrafficBytes / SPARK_TRAFFIC_LIMIT_BYTES) * 100)
    const tPctText = tPct > 0 && tPct < 0.01 ? "<0.01%" : `${tPct.toFixed(2)}%`
    trafficTop.textContent = `Трафик (${summary.trafficMonth}): ${formatBytesRu(summary.monthlyTrafficBytes)} из 10 ГБ (${tPctText})`
    trafficFill.style.width = `${Math.max(summary.monthlyTrafficBytes > 0 ? 1.5 : 0, tPct)}%`
    trafficFill.dataset.level = tPct >= 85 ? "danger" : tPct >= 60 ? "warn" : "ok"
    trafficMeta.textContent = "Оценка скачанных полезных данных за текущий календарный месяц (UTC)"

    updatedLabel.textContent = `Обновлено: ${new Date(summary.fetchedAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" })} (кэш 5 мин)`
  }

  refreshBtn.addEventListener("click", async () => {
    const current = opts.getSummary()
    const waitLeft = current
      ? Math.ceil((STORAGE_MANUAL_COOLDOWN_MS - (Date.now() - current.fetchedAt)) / 1000)
      : 0
    if (waitLeft > 0) {
      updatedLabel.textContent = `Подождите ${waitLeft} с до следующего обновления`
      return
    }
    refreshBtn.disabled = true
    errBox.style.display = "none"
    try {
      const res = await opts.refreshSummary(true)
      renderStats(res)
    } catch (err) {
      errBox.textContent = isPermissionDeniedError(err)
        ? "Нет доступа к notes/storage или notes/traffic — добавьте их в Firebase Console → Rules."
        : formatFirebaseError(err)
      errBox.style.display = "block"
    } finally {
      refreshBtn.disabled = false
    }
  })

  body.append(errBox, meterWrap, trafficWrap, quotaHint, footer)
  modal.append(header, body)
  overlay.appendChild(modal)
  opts.appEl.appendChild(overlay)

  const initialSummary = opts.getSummary()
  renderStats(initialSummary)
  if (!initialSummary) {
    void opts
      .refreshSummary(false)
      .then((res) => {
        if (opts.isStillActive(overlay)) renderStats(res)
      })
      .catch((err) => {
        if (opts.isStillActive(overlay)) {
          errBox.textContent = isPermissionDeniedError(err)
            ? "Нет доступа к notes/storage или notes/traffic — добавьте их в Firebase Console → Rules."
            : formatFirebaseError(err)
          errBox.style.display = "block"
        }
      })
  }

  return overlay
}
