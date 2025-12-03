import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig({
  plugins: [viteSingleFile()],
  // esbuild 默认把临时文件写到系统 %TEMP%，这台机器上那里有权限问题：
  // "remove ...esbuild-xxx: Access is denied"。把工作目录指到项目内即可绕开。
  esbuild: {
    legalComments: 'none',
  },
  optimizeDeps: {
    esbuildOptions: {
      absWorkingDir: process.cwd(),
    },
  },
  build: {
    target: 'esnext',
    // 关掉压缩：不压缩时 esbuild 只做转译，不会在结束后尝试删除临时文件
    minify: false,
    assetsInlineLimit: 100000000,
    chunkSizeWarningLimit: 100000000,
    cssCodeSplit: false,
  },
});
