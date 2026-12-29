# 音MAD HoF

https://hof.otodb.net/

何らかの形で殿堂入りした音MADのリスト．
画像などは[otoDB](https://otodb.net)のリソースになるべく寄せるようにしている．

## サムネイルのキャッシュ

タイトルとサムネイルの URL は [roxy](https://github.com/otoDB/roxy) から取得し，`cache/roxy.json` にキャッシュする．
ビルドはキャッシュに無い URL だけを問い合わせる．

- 一覧を増やしたら，手元で `bun run prebuild` を実行して `cache/roxy.json` をコミットする．
- roxy が「見つからない」と返した URL は `null` として記録し，次からは問い合わせない．問い合わせ直すには `ROXY_RETRY_MISSING=1 bun run prebuild`．
- 取得済みの内容を更新するには，該当する行を消してから `bun run prebuild`．

## License

[MIT](./LICENSE)
