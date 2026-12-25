# abfMobile 构建

最低 iOS 15.0，使用 Xcode 16 或更新版本。工程包含共享 Scheme。以下命令在仓库根目录执行。协议测试在 macOS 使用 Swift Package 运行，读取与桌面相同的 v1 样例。

```sh
swift test --package-path ios --scratch-path build/swift
xcodebuild -project ios/abfMobile.xcodeproj -scheme abfMobile -showdestinations
xcodebuild -project ios/abfMobile.xcodeproj -scheme abfMobile -destination 'generic/platform=iOS Simulator' -derivedDataPath build/ios build
xcodebuild -project ios/abfMobile.xcodeproj -scheme abfMobile -configuration Release -destination 'generic/platform=iOS' -derivedDataPath build/ios CODE_SIGNING_ALLOWED=NO build
```

模拟器需要已安装的 iOS 运行时。扫码、相机授权、钥匙串、网络切换和休眠恢复需要用真机验证。Debug 仅允许本机回环使用明文 WebSocket。真机的回环地址指向手机自身，连接 Mac 请配置可信 WSS。

## 签名与 IPA

先在 Xcode 中选择有权限的 Apple 开发团队并注册唯一的 Bundle ID，配置证书和描述文件。示例标识 `local.abf.mobile` 需要替换。仅需安装到开发设备时可以在 Xcode 选择已连接的 iPhone 后运行。要导出 IPA，请按所选分发方式在 Xcode Organizer 确认导出选项，或提供匹配的 `ExportOptions.plist`，设置环境变量后执行以下命令。

```sh
xcodebuild -project ios/abfMobile.xcodeproj -scheme abfMobile -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath build/ios \
  DEVELOPMENT_TEAM="$TEAM_ID" PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" \
  -archivePath build/abfMobile.xcarchive archive
xcodebuild -exportArchive -archivePath build/abfMobile.xcarchive \
  -exportOptionsPlist "$EXPORT_OPTIONS" -exportPath build/ios-export
```

未签名的 .app 只用于编译检查。安装包需由匹配的团队签名，证书、私钥和描述文件均不得加入仓库。

## 模拟器演示

在 Debug 模拟器的 Run 参数中加入 `-abfDemo`，使用共享样例直接打开项目列表。可查看任务详情、回答问题、新建、追加和停止。演示不会发起网络连接或读写钥匙串。移除此参数即可恢复扫码流程。Release 构建不包含演示数据。
