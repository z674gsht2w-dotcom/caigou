// Firebase 前端配置（公开的，可以放在仓库里）。
// 为什么公开也安全：apiKey 只是“这个项目叫什么”，不是密码。
// 真正管事的是：① 只有登录了的账号才能请求；② Firestore 安全规则（见 firestore.rules）只放行
// members 表里登记过的两个账号，其他账号、没登录的请求一律被拒绝。
// 在 Firebase 后台填好后，把 apiKey 和 projectId 填在下面；两项都空着就是“没启用云同步”，App 只用本机数据。
export const FIREBASE = {
  apiKey: 'AIzaSyCk3QGFl_IVL_UTNIsy-Rg9gQ2B8xKv9NI',
  projectId: 'mailatu-erp',
};
