// Loaded by dev/proof-window.ts into a proof's own Herdr window on a Mac, and into nothing else (task P31.SS1.SH1.T5).
// It changes that one process only: no setting of the Mac, no other window, no file of the app.
//
//   Seen by nobody.  Herdr puts a window whose place is off every screen back on the screen, and it does not stay hidden
//                    (`open -j`). So each window of the process has no opacity, takes no click, and the program is in no
//                    Dock and never comes to the front. `herdr-app shot` draws its frame all the same.
//   Not held back.   About 30 s after its start macOS puts a program whose windows nobody sees in its background class
//                    (priority 4 in place of 46), where a draw can stand still in its middle, and Herdr stops a draw at
//                    about 50 ms. The program says that it does work the user asked for, and stays at 46. Measured on
//                    30 Dec 2026, three windows each way: 9 draws of 20 ms and up with it, 64 without; no gap over 30 ms
//                    in either, so whether a stopped draw is gone with it is not shown.
#import <AppKit/AppKit.h>
#import <objc/runtime.h>

static id activity;

static void unseen(NSWindow *w) {
  // Through the replaced setter: whatever is asked for, it is 0.
  w.alphaValue = 0;
  w.ignoresMouseEvents = YES;
  w.collectionBehavior = (w.collectionBehavior & ~NSWindowCollectionBehaviorManaged) |
                         NSWindowCollectionBehaviorTransient | NSWindowCollectionBehaviorIgnoresCycle;
}

/** Puts `with(the old one)` in the place of a class's method; a method this macOS does not have is left out. */
static void replace(Class c, SEL s, id (^with)(IMP was)) {
  Method m = class_getInstanceMethod(c, s);
  if (m) method_setImplementation(m, imp_implementationWithBlock(with(method_getImplementation(m))));
}

__attribute__((constructor)) static void begin(void) {
  // The programs the window starts (terminals, fleetctl) get none of this.
  unsetenv("DYLD_INSERT_LIBRARIES");
  if (!getenv("HERDR_PROOF_WINDOW")) return;
  @autoreleasepool {
    activity = [[[NSProcessInfo processInfo]
        beginActivityWithOptions:(NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical)
                          reason:@"a proof window"] retain];

    replace([NSWindow class], @selector(setAlphaValue:), ^id(IMP was) {
      return [^(NSWindow *w, CGFloat a) { ((void (*)(id, SEL, CGFloat))was)(w, @selector(setAlphaValue:), 0); } copy];
    });
    for (NSString *name in @[ @"orderFront:", @"makeKeyAndOrderFront:" ]) {
      SEL s = NSSelectorFromString(name);
      replace([NSWindow class], s, ^id(IMP was) {
        return [^(NSWindow *w, id from) { unseen(w); ((void (*)(id, SEL, id))was)(w, s, from); } copy];
      });
    }
    replace([NSWindow class], @selector(orderFrontRegardless), ^id(IMP was) {
      return [^(NSWindow *w) { unseen(w); ((void (*)(id, SEL))was)(w, @selector(orderFrontRegardless)); } copy];
    });
    replace([NSWindow class], @selector(orderWindow:relativeTo:), ^id(IMP was) {
      return [^(NSWindow *w, NSWindowOrderingMode mode, NSInteger other) {
        unseen(w);
        ((void (*)(id, SEL, NSWindowOrderingMode, NSInteger))was)(w, @selector(orderWindow:relativeTo:), mode, other);
      } copy];
    });

    replace([NSApplication class], @selector(setActivationPolicy:), ^id(IMP was) {
      return [^BOOL(NSApplication *a, NSApplicationActivationPolicy p) {
        return ((BOOL (*)(id, SEL, NSInteger))was)(a, @selector(setActivationPolicy:), NSApplicationActivationPolicyAccessory);
      } copy];
    });
    replace([NSApplication class], @selector(activateIgnoringOtherApps:), ^id(IMP was) {
      return [^(NSApplication *a, BOOL yes) {} copy];
    });
    replace([NSApplication class], NSSelectorFromString(@"activate"), ^id(IMP was) {
      return [^(NSApplication *a) {} copy];
    });

    // Says that it is in: without it the window would be on the owner's screen, and proof-window.ts ends it.
    const char *said = getenv("HERDR_PROOF_HELPER");
    if (said) [@"in" writeToFile:@(said) atomically:YES encoding:NSUTF8StringEncoding error:nil];
  }
}
