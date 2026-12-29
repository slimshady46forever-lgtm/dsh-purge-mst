# cwd template compatibility fix

This fix has been incorporated into Purge Community `1.2.0`; the original local compatibility package was `1.1.71-compat.cwd.1`. This release only fixes the missing variable bug in prompt word rendering and does not extend or reapply the host patch.

Relate upstream issue #114 and PR #115 (the original upstream warehouse is no longer accessible, and the number is only for historical records). Native DSH 0.2.1-rc.1 also only registers provider/model, and injecting `Your working directory is {{cwd}}.` will report an error before the request is sent.

The - configuration template personaSuffix is empty to avoid the configuration layer requiring variables that do not exist.
- runs on the basis of whether cwd in Assembled.variables exists and does not undensened select dynamic suffix or static regression.
- does not modify the user alert file, does not cover non-default custom suffixes, changes the host assembly in place; repeats the processing of thiphones, etc.
- does not alter the model interface, other logic of identity/rule processing, set-up and stand-alone interface plugins.

Perform regression tests using the DSH real system-prompt module:

```sh
node test/cwd-compat.mjs /absolute/path/to/dsh-system-prompt/lib/index.js
```

Tests to cover missing, undefined, valid path and empty string; each retests without suffix, old cwd and custom suffix, 12 scenes. Rendering tests are not the same as verifying the compatibility of all Purge patches with the new version of DSH; acceptances of parent dialogue require a separate check after reloading the plugin.
