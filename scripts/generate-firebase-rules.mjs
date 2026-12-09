#!/usr/bin/env node
import fs from "fs"
import path from "path"
import process from "process"
import { fileURLToPath } from "url"

const DEFAULT_INPUT = "firebase.participants.local.json"
const DEFAULT_OUTPUT = "firebase.database.rules.local.json"

const EXAMPLE_PARTICIPANTS = {
  master: "master@example.com",
  players: ["player1@example.com", "player2@example.com"],
}

function escapeRegexLiteral(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function validateEmail(raw, label) {
  const email = String(raw ?? "").trim()
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(`Invalid email for ${label}: "${raw}"`)
  }
  return email
}

function buildDocSchema(allowDeletePredicate) {
  return {
    ".write": allowDeletePredicate,
    snapshot: {
      ".validate": "newData.isString() && newData.val().length <= 16000000",
    },
    snapshotRev: {
      ".validate": "newData.isString() && newData.val().length <= 128",
    },
    updatedAt: {
      ".validate": "newData.isNumber() && newData.val() >= 0",
    },
    updates: {
      $updateId: {
        ".validate": "newData.isString() && newData.val().length <= 4000000",
      },
    },
    presence: {
      $clientId: {
        ".validate": "newData.hasChildren(['uid'])",
        uid: {
          ".validate": "newData.isString() && newData.val() === auth.uid",
        },
        ts: {
          ".validate": "newData.isNumber()",
        },
        startedAt: {
          ".validate": "newData.isNumber()",
        },
        data: {
          ".validate": "newData.isString() && newData.val().length <= 65536",
        },
        $other: {
          ".validate": false,
        },
      },
    },
    $other: {
      ".validate": false,
    },
  }
}

export function buildFirebaseRules(participants) {
  const masterEmail = validateEmail(participants?.master, "master")
  const rawPlayers = Array.isArray(participants?.players) ? participants.players : []

  const seen = new Set([masterEmail.toLowerCase()])
  const allEmails = [masterEmail]

  for (let i = 0; i < rawPlayers.length; i++) {
    const playerEmail = validateEmail(rawPlayers[i], `players[${i}]`)
    const lower = playerEmail.toLowerCase()
    if (!seen.has(lower)) {
      seen.add(lower)
      allEmails.push(playerEmail)
    }
  }

  const masterRegex = `/^${escapeRegexLiteral(masterEmail)}$/i`
  const whitelistRegex = `/^(${allEmails.map(escapeRegexLiteral).join("|")})$/i`

  const verifiedAuth = "auth != null && auth.token.email_verified == true"
  const isMaster = `${verifiedAuth} && auth.token.email.matches(${masterRegex})`
  const isWhitelisted = `${verifiedAuth} && auth.token.email.matches(${whitelistRegex})`
  const isOwnerOrMaster = `${isWhitelisted} && (auth.uid === $uid || auth.token.email.matches(${masterRegex}))`

  const sharedDocSchema = buildDocSchema(
    `${isWhitelisted} && (newData.exists() || !data.child('snapshot').exists() || auth.token.email.matches(${masterRegex}))`,
  )
  sharedDocSchema[".read"] = isWhitelisted
  sharedDocSchema[".validate"] = "$noteId.matches(/^[a-z0-9-]+$/)"

  const personalDocSchema = buildDocSchema(isOwnerOrMaster)
  personalDocSchema[".validate"] = "$noteId.matches(/^[A-Za-z0-9_-]+$/)"

  return {
    rules: {
      ".read": false,
      ".write": false,
      notes: {
        nicknames: {
          ".read": isWhitelisted,
          $emailKey: {
            ".write": isMaster,
            ".validate": "newData.isString() && newData.val().length <= 80",
          },
        },
        storage: {
          ".read": isMaster,
          $docKey: {
            ".write": isWhitelisted,
            ".validate": "newData.isNumber() && newData.val() >= 0 && newData.val() <= 104857600",
          },
        },
        traffic: {
          ".read": isMaster,
          $month: {
            ".validate": "$month.matches(/^\\d{4}-\\d{2}$/)",
            downloadBytes: {
              ".write": isWhitelisted,
              ".validate":
                "newData.isNumber() && newData.val() >= (data.exists() ? data.val() : 0)",
            },
          },
        },
        shared: {
          $noteId: sharedDocSchema,
        },
        players: {
          ".read": isMaster,
          $uid: {
            ".read": isOwnerOrMaster,
            ".write": isOwnerOrMaster,
            ".validate": "newData.hasChildren(['uid', 'displayName', 'updatedAt'])",
            uid: {
              ".validate": "newData.isString() && newData.val() === $uid",
            },
            displayName: {
              ".validate": "newData.isString() && newData.val().length <= 120",
            },
            email: {
              ".validate": "newData.isString() && newData.val().length <= 254",
            },
            photoURL: {
              ".validate": "newData.isString() && newData.val().length <= 2048",
            },
            updatedAt: {
              ".validate": "newData.isNumber()",
            },
            $other: {
              ".validate": false,
            },
          },
        },
        personal: {
          $uid: {
            ".read": isOwnerOrMaster,
            ".write": isOwnerOrMaster,
            meta: {
              $noteId: {
                ".validate":
                  "$noteId.matches(/^[A-Za-z0-9_-]+$/) && newData.hasChildren(['title', 'kind', 'updatedAt'])",
                title: {
                  ".validate": "newData.isString() && newData.val().length <= 200",
                },
                kind: {
                  ".validate":
                    "newData.isString() && (newData.val() === 'doc' || newData.val() === 'canvas' || newData.val() === 'sheet')",
                },
                order: {
                  ".validate": "newData.isNumber()",
                },
                createdAt: {
                  ".validate": "newData.isNumber()",
                },
                updatedAt: {
                  ".validate": "newData.isNumber()",
                },
                $other: {
                  ".validate": false,
                },
              },
            },
            docs: {
              $noteId: personalDocSchema,
            },
            $other: {
              ".validate": false,
            },
          },
        },
      },
    },
  }
}

function parseArgs(argv) {
  let example = false
  let inputPath = DEFAULT_INPUT
  let outputPath = DEFAULT_OUTPUT

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--example") {
      example = true
    } else if (arg === "--input" && i + 1 < argv.length) {
      inputPath = argv[++i]
    } else if (arg === "--output" && i + 1 < argv.length) {
      outputPath = argv[++i]
    }
  }

  return { example, inputPath, outputPath }
}

function main() {
  const { example, inputPath, outputPath } = parseArgs(process.argv.slice(2))

  if (example) {
    const rules = buildFirebaseRules(EXAMPLE_PARTICIPANTS)
    process.stdout.write(`${JSON.stringify(rules, null, 2)}\n`)
    return
  }

  const resolvedInput = path.resolve(process.cwd(), inputPath)
  if (!fs.existsSync(resolvedInput)) {
    console.error(
      `Файл со списком участников не найден: ${inputPath}\n` +
        `Создайте ${DEFAULT_INPUT} со структурой:\n` +
        `{\n  "master": "master@example.com",\n  "players": ["player1@example.com", "player2@example.com"]\n}\n` +
        `Либо запустите с флагом --example для просмотра примера правил.`,
    )
    process.exit(1)
  }

  const raw = JSON.parse(fs.readFileSync(resolvedInput, "utf8"))
  const rules = buildFirebaseRules(raw)
  const resolvedOutput = path.resolve(process.cwd(), outputPath)
  fs.writeFileSync(resolvedOutput, `${JSON.stringify(rules, null, 2)}\n`, "utf8")
  console.log(`Generated ${outputPath} from ${inputPath}`)
}

const isMainModule =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isMainModule) {
  main()
}
