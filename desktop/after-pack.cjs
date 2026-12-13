// signAndEditExecutable is off (the signing tools need symlink rights on Windows), so the icon is put into the exe here
const path = require('path');
exports.default = async (ctx) => {
  const { rcedit } = await import('rcedit');
  const exe = path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.exe`);
  await rcedit(exe, { icon: path.join(__dirname, 'icons', 'app.ico'), 'version-string': { ProductName: 'Auralis', FileDescription: 'Auralis', CompanyName: 'NOVEX Labs' } });
};
