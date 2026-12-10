# translator: 投稿の翻訳サーバー

42GRAM BBS（と、これからの 42GRAM）で、読む人の言語に投稿を訳すためのサーバーです。
仕様は [docs/TRANSLATION.md](../docs/TRANSLATION.md)。

- **どこでも動きます。** Node.js 22.13 以降だけで動き、npm のパッケージは使いません
  （キャッシュは Node に入っている `node:sqlite`）。Cloudflare の機能（Workers AI・KV・D1
  など）は使わないので、将来の分散型のサーバーにもそのまま移せます。
- **記録はしません。** 訳すのは表示のためだけで、チェーンには何も書きません。止まっても
  掲示板は動きます（「翻訳する」が使えなくなるだけ）。
- **訳すもの（エンジン）は自分で置けるものだけ:** LibreTranslate（Argos Translate）か、
  `/v1/chat/completions` の形で呼べる自分の言語モデル（Ollama・vLLM・llama.cpp など）。

## 動かす

```sh
cd translator
cp translator.example.json translator.json   # 設定（下）を書く
node src/server.mjs translator.json
# → translator libretranslate on http://127.0.0.1:8795
```

エンジンの例:

```sh
# LibreTranslate を同じパソコンに置く（例: Docker）
docker run -p 5000:5000 libretranslate/libretranslate
```

エンジンのキーは `translator.json` に書かず、環境変数 `TRANSLATOR_ENGINE_KEY` でも渡せます。

## 設定（translator.json）

| 項目 | 意味 | 例・既定 |
| --- | --- | --- |
| `port`, `host` | 待ち受け | `8795`, `127.0.0.1`（外から受けるときは前にプロキシを置く） |
| `allowedOrigins` | このサーバーを使ってよいページのサイト（CORS）。ほかのサイトのページからは断ります | `["https://42g.pages.dev"]` |
| `trustProxy` | 前に置いたプロキシの `X-Forwarded-For` の**最後の**アドレス（プロキシが付け足したもの）を読む人として使う（読む人ごとの上限に使う）。プロキシは 1 段だけ、プロキシを通らずに届かないようにしてから `true` に | `false` |
| `cache` | 訳したものを置く SQLite ファイル。`"memory"` か省略でメモリだけ | `"translations.sqlite"` |
| `engine` | `{ "type": "libretranslate", "url": "…", "apiKey": "" }`、`{ "type": "openai-compatible", "url": "http://127.0.0.1:11434/v1", "model": "…" }`、`{ "type": "echo" }`（試験用） | |
| `languages` | 訳す先として受ける言語（掲示板の「翻訳する言語」） | `ja en zh zh-Hant zh-TW ko es fr de pt it ru uk ar hi id ms th vi tr pl nl` |
| `limits` | `perMinute`（1 人 1 分の回数）、`clientCharsPerDay`（1 人 1 日の文字数）、`charsPerDay`（エンジンに回す 1 日の文字数。キャッシュから返した分は数えない） | `30`, `20000`, `500000` |

1 回に送れるのは 50 かけら・合わせて 2,000 文字まで、1 かけら 420 文字まで（CAWDBP の本文の上限）。

## API

```
GET  /v1/health
  → { "ok": true, "engine": "libretranslate", "languages": ["ja", "en", …], "limits": { … } }

POST /v1/translate   (Content-Type: application/json)
  { "target": "ja", "texts": ["Hello", "How are you?"] }
  → { "target": "ja", "engine": "libretranslate",
      "results": [ { "text": "こんにちは", "source": "en" }, … ] }
```

- 元が読む人の言語のときは `{ "text": 原文, "source": "ja", "same": true }`。文字のない
  かけら（数字・記号・絵文字だけ）はエンジンに回さず、そのまま返します。
- エラーは `{ "error": "…" }`: `UNSUPPORTED_TARGET`・`BAD_TEXTS`（400）、
  `TEXT_TOO_LONG`・`REQUEST_TOO_LONG`（413）、`ORIGIN_NOT_ALLOWED`（403）、
  `RATE_LIMITED`・`DAILY_LIMIT`・`SERVER_DAILY_LIMIT`（429、`Retry-After` 付き）、
  `ENGINE_UNAVAILABLE`（503）。

## サイトにつなぐ

`web/src/site-config.mjs` のサイトの `translator` に、このサーバーの https のアドレスを
書きます（今は `null` で、掲示板はパソコンの Chrome に組み込みの翻訳だけを使います）。

## テスト

```sh
node --test test/*.test.mjs
```
