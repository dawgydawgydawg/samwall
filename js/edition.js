/* Which Samwall this is. 'full' = sideloaded build with the on-TV helper service.
 * tools/build-store.sh rewrites this to 'store' for the Samsung TV app store, where third-party apps may not
 * ship a service: no helper, so no Frigate built-in login relay and no self-signed HTTPS relay. */
window.CW_EDITION = 'full';
