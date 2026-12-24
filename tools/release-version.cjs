// Tells commit-and-tag-version where Canopy's version is. In Cargo.toml and
// in Cargo.lock it is the line after the name of the package.
const version = /^(name = "canopy"\r?\nversion = ")([^"]+)(")/m;

module.exports.readVersion = (contents) => {
  const found = version.exec(contents);
  if (!found) throw Error("Found no version for the canopy package");
  return found[2];
};

module.exports.writeVersion = (contents, next) => {
  module.exports.readVersion(contents);
  return contents.replace(
    version,
    (_, before, _old, after) => before + next + after,
  );
};
