/* stylelint token 纪律：组件样式只允许消费 var(--folio-*)，
 * 禁止裸颜色 / 裸圆角 / 裸阴影字面量（tokens 目录豁免）。 */
export default {
  extends: ["stylelint-config-standard"],
  ignoreFiles: ["src/tokens/**"],
  rules: {
    "color-named": "never",
    "declaration-property-value-disallowed-list": [
      {
        "/^(border(-[a-z]+)?-radius)$/": ["/^[1-9]/"],
        "/^box-shadow$/": ["/^((?!var\\().)*$/"],
      },
      {
        message:
          "Folio token 纪律：圆角与阴影必须使用 var(--folio-*) token，禁止字面量。",
      },
    ],
  },
  overrides: [
    {
      // CSS Modules：camelCase 类名约定
      files: ["**/*.module.css"],
      rules: { "selector-class-pattern": "^[a-z][a-zA-Z0-9]*$" },
    },
  ],
};
