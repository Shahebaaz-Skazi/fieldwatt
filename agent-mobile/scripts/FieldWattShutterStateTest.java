import expo.modules.fieldwattshutter.FieldWattShutterState;
import expo.modules.fieldwattshutter.FieldWattShutterState.KeyDecision;
import expo.modules.fieldwattshutter.FieldWattShutterState.LifecycleSnapshot;

public class FieldWattShutterStateTest {
  private static int passed = 0;

  private static void assertTrue(boolean cond, String msg) {
    if (!cond) {
      throw new AssertionError("FAIL: " + msg);
    }
  }

  private static void assertEquals(Object expected, Object actual, String msg) {
    if (expected == null ? actual != null : !expected.equals(actual)) {
      throw new AssertionError("FAIL: " + msg + " expected=" + expected + " actual=" + actual);
    }
  }

  private static FieldWattShutterState newArmedState(String sessionId) {
    FieldWattShutterState s = new FieldWattShutterState();
    s.onModuleCreated(true, true);
    s.activateSession(sessionId, true, true, true);
    return s;
  }

  public static void main(String[] args) {
    // 1. DOWN followed by UP
    {
      FieldWattShutterState s = newArmedState("cam_1");
      KeyDecision down = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 0, 1000L, 7, 1005L, false, true);
      assertTrue(down.consumed && down.emit, "Test 1: DOWN emits and consumes");
      assertEquals("cam_1", down.sessionId, "Test 1: session matches");
      KeyDecision up = s.handleKeyEvent(FieldWattShutterState.ACTION_UP, 24, 0, 1000L, 7, 1050L, false, true);
      assertTrue(up.consumed && !up.emit, "Test 1: UP consumes without re-emitting");
      assertEquals(0, s.getSnapshot().trackedPressCount, "Test 1: press cleared after UP");
      // Unrelated key forwarded
      KeyDecision volMute = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 164, 0, 1100L, 7, 1100L, false, true);
      assertTrue(!volMute.consumed && !volMute.emit, "Test 1: unsupported key forwarded");
      passed++;
      System.out.println("PASS [Test 1]: DOWN followed by UP + unrelated key forwarding");
    }

    // 2. DOWN without UP followed by a genuinely new DOWN + stale press pruning
    {
      FieldWattShutterState s = newArmedState("cam_1");
      KeyDecision firstDown = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 0, 2000L, 7, 2001L, false, true);
      assertTrue(firstDown.consumed && firstDown.emit, "Test 2: first DOWN emits");
      // Missing ACTION_UP! Next physical press arrives with new downTime=2500L, repeatCount=0
      KeyDecision secondDown = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 0, 2500L, 7, 2501L, false, true);
      assertTrue(secondDown.consumed && secondDown.emit, "Test 2: new DOWN with new downTime is NOT locked out");
      // Stale press eviction check after 35 seconds across devices
      for (int dev = 100; dev < 140; dev++) {
        s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 0, 3000L + dev, dev, 3000L, false, true);
      }
      assertTrue(s.getSnapshot().trackedPressCount <= 32, "Test 2: tracked map bounded <= 32");
      KeyDecision afterTtl = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 0, 50000L, 7, 40000L, false, true);
      assertTrue(afterTtl.consumed && afterTtl.emit && s.getSnapshot().trackedPressCount == 1, "Test 2: stale entries pruned after TTL");
      passed++;
      System.out.println("PASS [Test 2]: Missing ACTION_UP recovery + bounded stale press pruning");
    }

    // 3. Held button repeat events
    {
      FieldWattShutterState s = newArmedState("cam_1");
      KeyDecision down = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 0, 4000L, 9, 4000L, false, true);
      assertTrue(down.consumed && down.emit, "Test 3: initial press emits once");
      KeyDecision rep1 = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 1, 4000L, 9, 4400L, false, true);
      KeyDecision rep2 = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 2, 4000L, 9, 4450L, false, true);
      assertTrue(rep1.consumed && !rep1.emit, "Test 3: repeatCount=1 consumed silently");
      assertTrue(rep2.consumed && !rep2.emit, "Test 3: repeatCount=2 consumed silently");
      passed++;
      System.out.println("PASS [Test 3]: Held button repeat events consumed without duplicate emits");
    }

    // 4. Multiple devices sending the same key code
    {
      FieldWattShutterState s = newArmedState("cam_1");
      KeyDecision dev1Down = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 0, 5000L, 1, 5000L, false, true);
      KeyDecision dev2Down = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 0, 5050L, 2, 5050L, false, true);
      assertTrue(dev1Down.consumed && dev1Down.emit, "Test 4: device 1 DOWN emits");
      assertTrue(dev2Down.consumed && dev2Down.emit, "Test 4: device 2 DOWN emits independently");
      KeyDecision dev1Up = s.handleKeyEvent(FieldWattShutterState.ACTION_UP, 24, 0, 5000L, 1, 5100L, false, true);
      assertTrue(dev1Up.consumed && !dev1Up.emit, "Test 4: device 1 UP consumed");
      KeyDecision dev2Rep = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 1, 5050L, 2, 5150L, false, true);
      assertTrue(dev2Rep.consumed && !dev2Rep.emit, "Test 4: device 2 hold unaffected by device 1 UP");
      passed++;
      System.out.println("PASS [Test 4]: Multiple input devices using same keyCode remain isolated");
    }

    // 5. Disabling interception between DOWN and UP
    {
      FieldWattShutterState s = newArmedState("cam_1");
      KeyDecision down = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 0, 6000L, 5, 6000L, false, true);
      assertTrue(down.consumed && down.emit, "Test 5: DOWN emits");
      assertTrue(s.deactivateSession("cam_1"), "Test 5: capture closes camera & deactivates cam_1");
      KeyDecision heldRep = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 1, 6000L, 5, 6200L, false, true);
      assertTrue(heldRep.consumed && !heldRep.emit, "Test 5: held repeat after close still consumed");
      KeyDecision up = s.handleKeyEvent(FieldWattShutterState.ACTION_UP, 24, 0, 6000L, 5, 6300L, false, true);
      assertTrue(up.consumed && !up.emit, "Test 5: corresponding UP after close still consumed");
      // Next press outside camera adjusts volume normally
      KeyDecision volAfterClose = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 0, 7000L, 5, 7000L, false, true);
      KeyDecision volUpAfterClose = s.handleKeyEvent(FieldWattShutterState.ACTION_UP, 24, 0, 7000L, 5, 7100L, false, true);
      assertTrue(!volAfterClose.consumed && !volUpAfterClose.consumed, "Test 5: subsequent volume keys forwarded cleanly");
      passed++;
      System.out.println("PASS [Test 5]: Disable between DOWN and UP consumes release and restores volume");
    }

    // 6. Activity background followed by foreground + Activity recreation preservation
    {
      FieldWattShutterState s = newArmedState("cam_1");
      s.onActivityBackground();
      assertTrue(!s.isEffectivelyEnabled(true), "Test 6: suspended on background");
      assertTrue(s.getSnapshot().jsRequested, "Test 6: jsRequested preserved across background");
      KeyDecision bgPress = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 24, 0, 8000L, 3, 8000L, false, true);
      assertTrue(!bgPress.consumed && !bgPress.emit, "Test 6: volume forwarded in background");
      s.onActivityForeground(true);
      assertTrue(s.isEffectivelyEnabled(true), "Test 6: restored on foreground if session valid");
      // Activity destroyed without module destroyed
      s.onActivityDestroyed();
      assertTrue(!s.isEffectivelyEnabled(true), "Test 6: suspended when Activity destroyed");
      s.onActivityForeground(true);
      assertTrue(s.isEffectivelyEnabled(true), "Test 6: restored after Activity recreation if module still live");
      passed++;
      System.out.println("PASS [Test 6]: Activity background/foreground & recreation lifecycle sync");
    }

    // 7. Native window focus loss and recovery
    {
      FieldWattShutterState s = newArmedState("cam_1");
      s.onWindowFocusChanged(false);
      assertTrue(!s.isEffectivelyEnabled(true), "Test 7: suspended on window focus loss");
      KeyDecision unfocusedPress = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 25, 0, 9000L, 3, 9000L, false, true);
      assertTrue(!unfocusedPress.consumed && !unfocusedPress.emit, "Test 7: forwarded without window focus");
      s.onWindowFocusChanged(true);
      assertTrue(s.isEffectivelyEnabled(true), "Test 7: restored on window focus recovery");
      KeyDecision focusedPress = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 25, 0, 9100L, 3, 9100L, false, true);
      assertTrue(focusedPress.consumed && focusedPress.emit, "Test 7: emits after focus recovery");
      passed++;
      System.out.println("PASS [Test 7]: Window focus loss suspends and recovery restores shutter");
    }

    // 9 (native). Old camera session cleanup after a new session activates + EditText check
    {
      FieldWattShutterState s = newArmedState("cam_1");
      s.activateSession("cam_2", true, true, true);
      boolean oldDeactivated = s.deactivateSession("cam_1");
      assertTrue(!oldDeactivated, "Test 9: old session cleanup rejected");
      assertEquals("cam_2", s.getSnapshot().activeSessionId, "Test 9: cam_2 still owns bridge");
      assertTrue(s.isEffectivelyEnabled(true), "Test 9: cam_2 remains effectively enabled");
      // EditText focus protects ENTER keys (66 / 160)
      KeyDecision enterInInput = s.handleKeyEvent(FieldWattShutterState.ACTION_DOWN, 66, 0, 9500L, 4, 9500L, true, true);
      assertTrue(!enterInInput.consumed && !enterInInput.emit, "Test 9: ENTER forwarded while EditText focused");
      passed++;
      System.out.println("PASS [Test 9-native]: Session ownership isolation + EditText Enter guard");
    }

    System.out.println("ALL NATIVE STATE TESTS PASSED (" + passed + " suites)");
  }
}
