export {};

// すべての一覧のデータを生成する。
// otoDB への問い合わせを 1 回で済ませるため、1 つのプロセスで順に実行する
await import("./generate_10sen");
await import("./generate_miru10");
await import("./kamihanki5sen_2026");
await import("./namahoso10sen_2026");
await import("./kakuresugi_2026");
