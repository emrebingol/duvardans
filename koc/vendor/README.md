# vendor

`anthropic-sdk.mjs`: resmi Anthropic TypeScript SDK'sı (`@anthropic-ai/sdk` 1.20.0), tarayıcı için tek dosya ES modülü olarak paketlendi.
Lisans: Apache-2.0 (`LICENSE-anthropic-sdk`). Yalnızca kullanıcı Ayarlar'da API anahtarı girdiğinde yüklenir.

Yeniden üretmek için:

```sh
npm install @anthropic-ai/sdk@1.20.0 esbuild
echo "import Anthropic from '@anthropic-ai/sdk'; export default Anthropic; export { Anthropic };" > entry.mjs
npx esbuild entry.mjs --bundle --format=esm --platform=browser --minify --legal-comments=eof --outfile=anthropic-sdk.mjs
```
